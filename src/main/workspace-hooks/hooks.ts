import { readFileSync, existsSync } from 'node:fs'
import { windowsComSpec } from '@orca/process-host/windows-system-binary'
import { wslBridgeOfflineDistroOfPath } from '../wsl/host-lifecycle/wsl-bridge-offline'
import { setTimeout as delay } from 'node:timers/promises'
import { access } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { MAX_ORCA_YAML_BYTES } from '#shared/workspace-setup/orca-yaml-file-limit'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import { parseOrcaYaml, parseOrcaYamlFile } from '#shared/workspace-setup/orca-yaml'
import { resolveHookCommandSourcePolicy } from '#shared/workspace-setup/hooks/hook-command-source-policy'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { getHookRuntimeTarget, hookWslDistro, resolveHookWslPaths } from './hook-runtime-target'
import { getSetupEnvVars, type HookWorkspaceIdentity } from './setup-hook-env-vars'
import { devcontainerSetup } from './devcontainer-setup'
import { buildPosixRunnerScript } from './setup-runner-script-text'
import { resolveHookCommand } from './windows-hook-command'
import { applyHostHookOrcaCliEnv, wslHookOrcaCliEnv } from './hook-orca-cli-env'
import { removeOrcaVirtualDisplayEnv } from '#shared/agent-launch/startup/parent-agent-session-env'
import { promptGuardShellEnv } from '../git/command-runner/git-environment/git-process-env'
import { dropIncoherentCondaActivationEnv } from '../pty/shell-startup/conda-activation-env'
import { overlayEnvironmentKeepingNames } from '#shared/shell/launch/environment-overlay'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import { orcaYamlPath } from './orca-yaml-path'
import type { HookRuntimeTarget } from './hook-runtime-target'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import { spawn } from 'node:child_process'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import { decodeWindowsShellOutput } from '../windows/windows-shell-output-decoding'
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

const UNCONFIRMED_STOP =
  'The archive script timed out and Orca could not confirm that its processes stopped. Check them before retrying removal.'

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

// A UNC drive-mount repo's file opens only through its drive path.
export function loadHooks(repoPath: string): OrcaHooks | null {
  // An offline bridge project's orca.yaml is reached only over 9P: it has no hooks now.
  if (wslBridgeOfflineDistroOfPath(repoPath)) {
    return null
  }
  const yamlPath = orcaYamlPath(repoPath)
  if (!existsSync(yamlPath)) {
    return null
  }

  try {
    const content = readFileSync(yamlPath, 'utf-8')
    return parseOrcaYaml(content)
  } catch {
    return null
  }
}

/** Single async read returning both presence and parsed hooks; only ENOENT means no file. */
export async function readHooksFileAsync(
  repoPath: string,
  beforeOpen?: () => void,
  invalidVersion?: string
) {
  if (wslBridgeOfflineDistroOfPath(repoPath)) {
    return { exists: false, hooks: null }
  }
  try {
    const options = { regularFileOnly: true, beforeOpen }
    const { buffer, stats } = await readNodeFileWithinLimit(
      orcaYamlPath(repoPath),
      MAX_ORCA_YAML_BYTES,
      options
    )
    const version = [stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(':')
    const text = buffer.toString('utf-8')
    const hooks = invalidVersion === version ? undefined : parseOrcaYamlFile(text)
    return hooks === undefined
      ? { exists: true, hooks: null, unreadable: true as const, invalidVersion: version }
      : { exists: true, hooks, text }
  } catch (error) {
    return isENOENT(error)
      ? { exists: false, hooks: null }
      : { exists: true, hooks: null, unreadable: true as const }
  }
}

/** `loadHooks` off the main thread's sync fs: a missing or unreadable file is no hooks either way. */
export async function loadHooksAsync(repoPath: string): Promise<OrcaHooks | null> {
  return (await readHooksFileAsync(repoPath)).hooks
}

export function hasHooksFile(repoPath: string): boolean {
  return existsSync(orcaYamlPath(repoPath))
}

export async function getEffectiveHooksAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string
): Promise<OrcaHooks | null> {
  return getEffectiveHooksFromConfig(repo, await loadHooksAsync(worktreePath ?? repo.path))
}

function resolveSetupCommandSource(
  repo: WorkspaceHookOwner,
  yamlHooks: OrcaHooks | null
): { source: 'yaml' | 'local' | 'both'; command: string } | null {
  const yamlSetup = yamlHooks?.scripts.setup?.trim()
  const localSetup = repo.hookSettings?.scripts.setup?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localSetup)
  })
  if (policy === 'local-only') {
    return localSetup ? { source: 'local', command: localSetup } : null
  }
  if (policy === 'run-both' && yamlSetup && localSetup) {
    return { source: 'both', command: `${yamlSetup}\n${localSetup}` }
  }
  return yamlSetup ? { source: 'yaml', command: yamlSetup } : null
}

export async function getSetupCommandSourceAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string
): Promise<{ source: 'yaml' | 'local' | 'both'; command: string } | null> {
  return resolveSetupCommandSource(repo, await loadHooksAsync(worktreePath ?? repo.path))
}

export async function runHook(
  hookName: 'setup' | 'archive',
  cwd: string,
  repo: WorkspaceHookOwner,
  hooksPath?: string,
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget,
  options: {
    identity?: HookWorkspaceIdentity
    timeoutMs?: number
    requireStoppedOnTimeout?: boolean
    hooks?: OrcaHooks
    extraEnv?: Record<string, string>
    projectStore?: ArchiveProjectStore
    verifyCheckout?: () => Promise<void>
  } = {}
  // Failed hooks without an observed exit are unverifiable to the removal gate (#19334).
): Promise<HookProcessOutcome> {
  const timeoutMs = options.timeoutMs ?? HOOK_TIMEOUT
  // A caller that already resolved the hooks passes them, so orca.yaml is read once.
  const hooks = options.hooks ?? (await getEffectiveHooksAsync(repo, hooksPath))
  const script = hooks?.scripts[hookName]

  if (!script) {
    return { success: true, output: '' }
  }

  const steps = hookName === 'setup' ? devcontainerSetup(repo, script) : undefined
  const distro = hookWslDistro(cwd, getHookRuntimeTarget(projectRuntime))
  if (distro) {
    const wslCli = wslHookOrcaCliEnv()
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
    return runWslProcess({
      distro,
      loginPath: 'preferred',
      script: `${wslCli.scriptPrefix}${buildPosixRunnerScript(script, steps)}`,
      // Match native Bash hook semantics; sh would reject Bash-only scripts inside WSL.
      shell: 'bash',
      cwd: toShellPath(cwd),
      env: guestEnv,
      timeoutMs: Math.max(0, deadline - Date.now())
    }).then(
      (result) => {
        // Stopping wsl.exe cannot prove the guest command stopped.
        if (options.requireStoppedOnTimeout && result.timedOut) {
          throw new Error(UNCONFIRMED_STOP)
        }
        return classifyHookProcessResult(result, { hookName, cwd, timeoutMs })
      },
      (error: unknown) => hookSpawnFailure(error, { hookName, cwd })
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
  const shellHookEnv = overlayEnvironmentKeepingNames(
    overlayEnvironmentKeepingNames(process.env, grant?.env),
    options.extraEnv
  )
  removeOrcaVirtualDisplayEnv(shellHookEnv, { ...grant?.env, ...options.extraEnv })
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
      let stopped: Promise<boolean> | undefined
      const closed = Promise.withResolvers<boolean>()
      const outcome = await new Promise<HookProcessOutcome>((resolve) => {
        // Keep the timeout verdict even when a TERM handler exits successfully.
        let settled = false
        let deadline: NodeJS.Timeout | undefined
        const settle = (result: HookProcessOutcome): void => {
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
        let child: ReturnType<typeof spawn>
        try {
          child = spawn(hookCommand.command, {
            cwd,
            shell,
            // Unattended hooks must suppress interactive Git prompts while retaining cached auth (#7652).
            env: promptGuardShellEnv(shellHookEnv),
            stdio: ['ignore', 'pipe', 'pipe'],
            // Hide Windows hook consoles to prevent flashes and focus theft.
            windowsHide: true,
            // POSIX groups let signals reach descendants; Windows detached would create a new console.
            ...(process.platform === 'win32' ? {} : { detached: true })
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
        const stdout = createOutputSink(HOOK_OUTPUT_LIMIT_BYTES)
        const stderr = createOutputSink(HOOK_OUTPUT_LIMIT_BYTES)
        child.stdout?.on('data', (chunk: Buffer | string) => !hideOutput && stdout.write(chunk))
        child.stderr?.on('data', (chunk: Buffer | string) => !hideOutput && stderr.write(chunk))
        // Unhandled stream errors crash main; retain exit reporting even when output fails.
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
          stream?.on('error', () => {})
        }
        child.on('error', (error) => {
          settle(
            hookProcessError(
              hideOutput ? new Error('Local archive process failed.') : error,
              readSink(stdout),
              readSink(stderr),
              { hookName, cwd }
            )
          )
        })
        child.on('close', (code, signal) => {
          closed.resolve(true)
          settle(
            classifyHookProcessResult(
              {
                code: signal ? null : code,
                stdout: readSink(stdout),
                stderr: readSink(stderr),
                timedOut: false
              },
              { hookName, cwd, timeoutMs }
            )
          )
        })
        // Arming after settlement could later signal a reused PID.
        if (!settled) {
          deadline = setTimeout(() => {
            settle(
              classifyHookProcessResult(
                { code: null, stdout: readSink(stdout), stderr: readSink(stderr), timedOut: true },
                { hookName, cwd, timeoutMs }
              )
            )
            // Terminate descendants too, with a SIGTERM grace period for cooperative hooks to clean up.
            const term = signalProcessTree(child, 'SIGTERM')
            if (options.requireStoppedOnTimeout) {
              stopped =
                process.platform === 'win32'
                  ? term
                  : delay(SIGTERM_GRACE_MS).then(() => forceTerminateProcessTree(child))
              return
            }
            setTimeout(() => {
              void forceTerminateProcessTree(child)
            }, SIGTERM_GRACE_MS).unref?.()
          }, timeoutMs)
        }
      })
      const drained = () => Promise.race([closed.promise, delay(1000, false, { ref: false })])
      if (stopped && (!(await stopped) || !(await drained()))) {
        throw new Error(UNCONFIRMED_STOP)
      }
      return outcome
    },
    // Writing the runner failed; runHook still reports a failed hook rather than rejecting.
    (error: unknown) => hookSpawnFailure(error, { hookName, cwd })
  )
}
