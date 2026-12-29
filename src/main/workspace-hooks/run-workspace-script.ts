import { access } from 'node:fs/promises'
import { spawnProcess } from '@orca/process-host'
import { windowsComSpec } from '@orca/process-host/windows-system-binary'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { createWslProcessGroupTermination } from '../git/command-runner/process-capture/wsl-process-group-termination'
import { promptGuardShellEnv } from '../git/command-runner/git-environment/git-process-env'
import { dropIncoherentCondaActivationEnv } from '../pty/shell-startup/conda-activation-env'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import { decodeWindowsShellOutput } from '../windows/windows-shell-output-decoding'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import {
  getHookRuntimeTarget,
  hookWslDistro,
  resolveHookWslPaths,
  type HookRuntimeTarget
} from './hook-runtime-target'
import { getSetupEnvVars, type HookWorkspaceIdentity } from './setup-hook-env-vars'
import { devcontainerSetup } from './devcontainer-setup'
import { buildPosixRunnerScript } from './setup-runner-script-text'
import { resolveHookCommand } from './windows-hook-command'
import { applyHostHookOrcaCliEnv, wslHookOrcaCliEnv } from './hook-orca-cli-env'
import {
  hookProcessError,
  hookSpawnFailure,
  classifyHookProcessResult,
  type HookProcessOutcome
} from './hook-process-result'
import { archiveProjectEnv, type ArchiveProjectStore } from './archive-project-env'

const HOOK_TIMEOUT = 120_000
const PROJECT_ENV_FAILURE = Object.freeze({
  success: false,
  output: 'Could not verify the project environment. Check project settings and retry removal.'
})

const SIGTERM_GRACE_MS = 2_000

/** Bound retained output without failing chatty hooks that otherwise succeed. */
const HOOK_OUTPUT_LIMIT_BYTES = 10 * 1024 * 1024

// cmd.exe writes its own messages in the OEM code page.
function readSink(sink: ReturnType<typeof createOutputSink>): string {
  const text = decodeWindowsShellOutput(sink.buffer())
  return sink.truncated() ? `${text}\n[output truncated at ${HOOK_OUTPUT_LIMIT_BYTES} bytes]` : text
}

async function getHookShell(): Promise<string> {
  if (process.platform === 'win32') {
    return windowsComSpec()
  }
  // Why: keep /bin/bash wherever it exists; non-FHS Linux (NixOS) has bash only on PATH.
  return access('/bin/bash').then(
    () => '/bin/bash',
    () => 'bash'
  )
}

type WorkspaceScript = 'setup' | 'archive' | 'verify'
type WorkspaceScriptOutcome = HookProcessOutcome & { terminationUnconfirmed?: boolean }

export type WorkspaceScriptOptions = {
  identity?: HookWorkspaceIdentity
  timeoutMs?: number
  extraEnv?: Record<string, string>
  projectStore?: ArchiveProjectStore
  verifyCheckout?: () => Promise<void>
  outputTailBytes?: number
}

export async function runWorkspaceScript(
  hookName: WorkspaceScript,
  script: string,
  cwd: string,
  repo: WorkspaceHookOwner,
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget,
  options: WorkspaceScriptOptions = {}
): Promise<WorkspaceScriptOutcome> {
  const timeoutMs = options.timeoutMs ?? HOOK_TIMEOUT
  const verify = hookName === 'verify'
  const tailBytes = options.outputTailBytes
  const steps = hookName === 'setup' ? devcontainerSetup(repo, script) : undefined
  const distro = hookWslDistro(cwd, getHookRuntimeTarget(projectRuntime))
  if (distro) {
    return runWslWorkspaceScript(
      distro,
      hookName,
      script,
      cwd,
      repo,
      { ...options, timeoutMs },
      steps
    )
  }

  let grant: Awaited<ReturnType<typeof archiveProjectEnv>>
  try {
    if (hookName === 'archive') {
      grant = await archiveProjectEnv(options.projectStore, repo, script, cwd)
    }
  } catch {
    return PROJECT_ENV_FAILURE
  }
  const hideOutput = Object.keys(grant?.env ?? {}).length > 0
  const shellHookEnv: NodeJS.ProcessEnv = { ...process.env, ...grant?.env, ...options.extraEnv }
  applyHostHookOrcaCliEnv(shellHookEnv)
  Object.assign(shellHookEnv, getSetupEnvVars(repo, cwd, options.identity))
  dropIncoherentCondaActivationEnv(shellHookEnv)

  return Promise.all([getHookShell(), resolveHookCommand(script, { failFast: true, steps })]).then(
    async ([shell, hookCommand]) => {
      try {
        await options.verifyCheckout?.()
        if (grant && !grant.isCurrent()) {
          await hookCommand.cleanup?.()
          return PROJECT_ENV_FAILURE
        }
      } catch (error) {
        await hookCommand.cleanup?.()
        throw error
      }
      return new Promise<WorkspaceScriptOutcome>((resolve) => {
        // Settle at the deadline even if the hook traps SIGTERM or keeps running (#19334).
        let settled = false
        let stoppingVerifier = false
        let deadline: NodeJS.Timeout | undefined
        const settle = (result: WorkspaceScriptOutcome): void => {
          if (settled) {
            return
          }
          settled = true
          if (deadline) {
            clearTimeout(deadline)
          }
          // A timed-out runner is being killed anyway; deleting it stops cmd before its next line.
          void hookCommand.cleanup?.()
          if (hideOutput && !result.success) {
            result.output +=
              '\nOutput hidden to protect project values. Check the local archive command in Project Settings.'
          }
          resolve(result)
        }
        // exec ignores detached; spawn creates the process group needed for tree termination.
        let child: ReturnType<typeof spawnProcess>
        try {
          const windows = process.platform === 'win32'
          child = spawnProcess({
            program: shell,
            args: windows
              ? ['/d', '/s', '/c', `"${hookCommand.command}"`]
              : ['-c', hookCommand.command],
            cwd,
            // Unattended hooks must suppress interactive Git prompts while retaining cached auth (#7652).
            env: promptGuardShellEnv(shellHookEnv),
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsVerbatimArguments: windows,
            detached: !windows
          })
        } catch (error) {
          settle(
            hookSpawnFailure(
              hideOutput ? new Error('Could not start the local archive command.') : error,
              { hookName, cwd }
            )
          )
          return
        }
        const stdout = createOutputSink(
          tailBytes ?? HOOK_OUTPUT_LIMIT_BYTES,
          tailBytes === undefined ? 'head' : 'tail'
        )
        const stderr = tailBytes === undefined ? createOutputSink(HOOK_OUTPUT_LIMIT_BYTES) : stdout
        const capture = () =>
          tailBytes === undefined
            ? { stdout: readSink(stdout), stderr: readSink(stderr) }
            : { stdout: decodeWindowsShellOutput(stdout.buffer()), stderr: '' }
        child.stdout?.on('data', (chunk: Buffer | string) => !hideOutput && stdout.write(chunk))
        child.stderr?.on('data', (chunk: Buffer | string) => !hideOutput && stderr.write(chunk))
        // Unhandled stream errors crash main; retain exit reporting even when output fails.
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
          stream?.on('error', () => {})
        }
        child.on('error', (error) => {
          if (stoppingVerifier) {
            return
          }
          const output = capture()
          settle(
            hookProcessError(
              hideOutput ? new Error('Local archive process failed.') : error,
              output.stdout,
              output.stderr,
              { hookName, cwd }
            )
          )
        })
        child.on('close', (code, signal) => {
          if (stoppingVerifier) {
            return
          }
          settle(
            classifyHookProcessResult(
              {
                code: signal ? null : code,
                ...capture(),
                timedOut: false
              },
              { hookName, cwd, timeoutMs }
            )
          )
        })
        // Arming after settlement could later signal a reused PID.
        if (!settled) {
          deadline = setTimeout(() => {
            const timedOut = () =>
              classifyHookProcessResult(
                { code: null, ...capture(), timedOut: true },
                { hookName, cwd, timeoutMs }
              )
            if (verify) {
              stoppingVerifier = true
              void stopVerificationProcess(child).then((confirmed) =>
                settle({ ...timedOut(), ...(confirmed ? {} : { terminationUnconfirmed: true }) })
              )
              return
            }
            settle(timedOut())
            // Terminate descendants too, with a SIGTERM grace period for cooperative hooks to clean up.
            void signalProcessTree(child, 'SIGTERM')
            setTimeout(() => {
              void forceTerminateProcessTree(child)
            }, SIGTERM_GRACE_MS).unref?.()
          }, timeoutMs)
        }
      })
    },
    // Writing the runner failed; runHook still reports a failed hook rather than rejecting.
    (error: unknown) => hookSpawnFailure(error, { hookName, cwd })
  )
}

async function runWslWorkspaceScript(
  distro: string,
  hookName: WorkspaceScript,
  script: string,
  cwd: string,
  repo: WorkspaceHookOwner,
  options: WorkspaceScriptOptions & { timeoutMs: number },
  steps: ReturnType<typeof devcontainerSetup>
): Promise<WorkspaceScriptOutcome> {
  const { timeoutMs, outputTailBytes: tailBytes } = options
  const verify = hookName === 'verify'
  const wslCli = await wslHookOrcaCliEnv()
  const deadline = Date.now() + timeoutMs
  const context = await resolveHookWslPaths(
    distro,
    [cwd, repo.path, options.identity?.workspacePath ?? cwd, ...Object.values(wslCli.env)],
    deadline
  )
  if (!context) {
    return classifyHookProcessResult(
      { code: null, stdout: '', stderr: '', timedOut: true },
      { hookName, cwd, timeoutMs }
    )
  }
  const { toShellPath } = context
  const wslEnv = getSetupEnvVars(repo, cwd, options.identity, toShellPath)
  // Forward unattended Git flags to WSL; keep host askpass out of the guest.
  const guardedEnv = promptGuardShellEnv(wslEnv)
  const guestEnv: Record<string, string> = {
    ...options.extraEnv,
    ...Object.fromEntries(
      Object.entries(wslCli.env).map(([key, value]) => [key, toShellPath(value)])
    ),
    ...wslEnv
  }
  for (const [key, value] of Object.entries(guardedEnv)) {
    if (value !== undefined && (key === 'GIT_TERMINAL_PROMPT' || key === 'GCM_INTERACTIVE')) {
      guestEnv[key] = value
    }
  }

  await options.verifyCheckout?.()
  const termination = verify ? createWslProcessGroupTermination(distro) : undefined
  return runWslProcess({
    distro,
    loginPath: 'preferred',
    script: `${wslCli.scriptPrefix}${tailBytes === undefined ? '' : 'exec 2>&1\n'}${buildPosixRunnerScript(script, steps)}`,
    // Match native Bash hook semantics; sh would reject Bash-only scripts inside WSL.
    shell: 'bash',
    cwd: toShellPath(cwd),
    env: guestEnv,
    timeoutMs: Math.max(0, deadline - Date.now()),
    maxOutputBytes: tailBytes,
    outputCapture: tailBytes === undefined ? undefined : 'tail',
    termination
  })
    .then((result) => ({
      ...classifyHookProcessResult(
        {
          ...result,
          stderr: termination?.stripControlOutput(result.stderr) ?? result.stderr
        },
        { hookName, cwd, timeoutMs }
      ),
      ...(verify && result.timedOut && !result.terminationConfirmed
        ? { terminationUnconfirmed: true }
        : {})
    }))
    .catch((error: unknown) => hookSpawnFailure(error, { hookName, cwd }))
}

async function stopVerificationProcess(child: ReturnType<typeof spawnProcess>): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      return await forceTerminateProcessTree(child)
    }
    const group = createPosixGroupTermination(child, () => {})
    child.once('close', group.close)
    try {
      return await group.stop()
    } finally {
      child.off('close', group.close)
    }
  } catch {
    return false
  }
}
