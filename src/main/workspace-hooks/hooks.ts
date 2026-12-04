import { readFileSync, existsSync, type Stats } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { getHookRuntimeTarget, getHookWslContext } from './hook-runtime-target'
import { getSetupEnvVars, type HookWorkspaceIdentity } from './setup-hook-env-vars'
import { applyHostHookOrcaCliEnv, wslHookOrcaCliEnv } from './hook-orca-cli-env'
import { promptGuardShellEnv } from '../git/command-runner/git-environment/git-process-env'
import { dropIncoherentCondaActivationEnv } from '../pty/shell-startup/conda-activation-env'
import { toLinuxPath } from '../../shared/file-access/wsl-paths'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import type { HookRuntimeTarget } from './hook-runtime-target'
import type { OrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { ProjectExecutionRuntimeResolution } from '../../shared/execution-host/project-execution-runtime'
import { spawn } from 'node:child_process'
import {
  forceTerminateProcessTree,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'

const HOOK_TIMEOUT = 120_000

type HookProcessOutcome = { success: boolean; output: string; exitCode?: number }

/** Timed-out hooks cannot prove completion, even if their SIGTERM handler exits 0 (#19334). */
function classifyHookProcessResult(
  result: { code: number | null; stdout: string; stderr: string; timedOut: boolean },
  context: { hookName: string; cwd: string; timeoutMs: number }
): HookProcessOutcome {
  const streams = `${result.stdout}\n${result.stderr}`
  if (result.timedOut) {
    const message = `Hook timed out after ${context.timeoutMs}ms.`
    console.error(`[hooks] ${context.hookName} hook failed in ${context.cwd}:`, message)
    return { success: false, output: `${streams}\n${message}`.trim() }
  }
  if (result.code !== 0) {
    // A signaled exit has no code for the removal gate to verify.
    const message =
      result.code === null
        ? 'Command was terminated without reporting an exit code.'
        : `Command failed with exit code ${result.code}.`
    console.error(`[hooks] ${context.hookName} hook failed in ${context.cwd}:`, message)
    return {
      success: false,
      output: `${streams}\n${message}`.trim(),
      ...(typeof result.code === 'number' ? { exitCode: result.code } : {})
    }
  }
  console.log(`[hooks] ${context.hookName} hook completed in ${context.cwd}`)
  return { success: true, output: streams.trim() }
}

const SIGTERM_GRACE_MS = 2_000

/** Bound retained output without failing chatty hooks that otherwise succeed. */
const HOOK_OUTPUT_LIMIT_BYTES = 10 * 1024 * 1024

function readSink(sink: ReturnType<typeof createOutputSink>): string {
  return sink.truncated()
    ? `${sink.text()}\n[output truncated at ${HOOK_OUTPUT_LIMIT_BYTES} bytes]`
    : sink.text()
}

function hookProcessError(
  error: Error,
  stdout: string,
  stderr: string,
  context: { hookName: string; cwd: string }
): HookProcessOutcome {
  const code = 'code' in error ? error.code : undefined
  console.error(`[hooks] ${context.hookName} hook failed in ${context.cwd}:`, error.message)
  return {
    success: false,
    output: `${stdout}\n${stderr}\n${error.message}`.trim(),
    ...(typeof code === 'number' ? { exitCode: code } : {})
  }
}

function hookSpawnFailure(
  error: unknown,
  context: { hookName: string; cwd: string }
): HookProcessOutcome {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[hooks] ${context.hookName} hook failed in ${context.cwd}:`, message)
  return { success: false, output: message }
}

async function getHookShell(): Promise<string> {
  if (process.platform === 'win32') {
    return process.env.ComSpec || 'cmd.exe'
  }
  // Why: keep /bin/bash wherever it exists; non-FHS Linux (NixOS) has bash only on PATH.
  return access('/bin/bash').then(
    () => '/bin/bash',
    () => 'bash'
  )
}

// A UNC drive-mount repo's file opens only through its drive path.
export function orcaYamlPath(repoPath: string): string {
  return windowsFsPath(join(repoPath, 'orca.yaml'))
}

export function loadHooks(repoPath: string): OrcaHooks | null {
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

export function hasHooksFile(repoPath: string): boolean {
  return existsSync(orcaYamlPath(repoPath))
}

const MAX_CACHED_ORCA_YAML_ENTRIES = 128

type CachedOrcaYamlHooks = {
  fingerprint: string
  hooks: OrcaHooks | null
}

const cachedOrcaYamlHooks = new Map<string, CachedOrcaYamlHooks>()
const inFlightOrcaYamlLoads = new Map<string, Promise<OrcaHooks | null>>()

function orcaYamlStatFingerprint(fileStats: Stats): string {
  return `${fileStats.mtimeMs}:${fileStats.ctimeMs}:${fileStats.size}:${fileStats.ino}`
}

function rememberOrcaYamlHooks(yamlPath: string, entry: CachedOrcaYamlHooks): void {
  cachedOrcaYamlHooks.delete(yamlPath)
  cachedOrcaYamlHooks.set(yamlPath, entry)
  if (cachedOrcaYamlHooks.size > MAX_CACHED_ORCA_YAML_ENTRIES) {
    const oldestKey = cachedOrcaYamlHooks.keys().next().value
    if (oldestKey !== undefined) {
      cachedOrcaYamlHooks.delete(oldestKey)
    }
  }
}

export async function loadHooksAsync(repoPath: string): Promise<OrcaHooks | null> {
  const yamlPath = orcaYamlPath(repoPath)
  let fileStats: Stats
  try {
    fileStats = await stat(yamlPath)
  } catch {
    cachedOrcaYamlHooks.delete(yamlPath)
    return null
  }
  if (!fileStats.isFile() || fileStats.size > MAX_ORCA_YAML_BYTES) {
    cachedOrcaYamlHooks.delete(yamlPath)
    return null
  }
  const fingerprint = orcaYamlStatFingerprint(fileStats)
  const cached = cachedOrcaYamlHooks.get(yamlPath)
  if (cached && cached.fingerprint === fingerprint) {
    rememberOrcaYamlHooks(yamlPath, cached)
    return cached.hooks
  }
  const pending = inFlightOrcaYamlLoads.get(yamlPath)
  if (pending) {
    return pending
  }
  const load = (async (): Promise<OrcaHooks | null> => {
    try {
      const { buffer, stats: readStats } = await readNodeFileWithinLimit(
        yamlPath,
        MAX_ORCA_YAML_BYTES,
        { regularFileOnly: true }
      )
      const hooks = parseOrcaYaml(buffer.toString('utf-8'))
      rememberOrcaYamlHooks(yamlPath, {
        fingerprint: orcaYamlStatFingerprint(readStats),
        hooks
      })
      return hooks
    } catch {
      cachedOrcaYamlHooks.delete(yamlPath)
      return null
    }
  })()
  inFlightOrcaYamlLoads.set(yamlPath, load)
  try {
    return await load
  } finally {
    if (inFlightOrcaYamlLoads.get(yamlPath) === load) {
      inFlightOrcaYamlLoads.delete(yamlPath)
    }
  }
}

export async function hasEffectiveArchiveScriptAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string,
  options: { canReadFilesystem?: () => Promise<boolean> } = {}
): Promise<boolean> {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  const archivePolicy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localArchive)
  })
  if (archivePolicy === 'local-only') {
    return Boolean(localArchive)
  }
  if (archivePolicy === 'run-both' && localArchive) {
    return true
  }
  if (options.canReadFilesystem && !(await options.canReadFilesystem())) {
    return false
  }
  const hooksRoot = worktreePath ?? repo.path
  const yamlHooks = await loadHooksAsync(hooksRoot)
  return Boolean(getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.archive)
}

export function getEffectiveHooks(
  repo: WorkspaceHookOwner,
  worktreePath?: string
): OrcaHooks | null {
  const hooksRoot = worktreePath ?? repo.path
  return getEffectiveHooksFromConfig(repo, loadHooks(hooksRoot))
}

export function getSetupCommandSource(
  repo: WorkspaceHookOwner,
  worktreePath?: string
): { source: 'yaml' | 'local' | 'both'; command: string } | null {
  const hooksRoot = worktreePath ?? repo.path
  const yamlHooks = loadHooks(hooksRoot)
  const yamlSetup = yamlHooks?.scripts.setup?.trim()
  const localSetup = repo.hookSettings?.scripts.setup?.trim()
  const rawPolicy = repo.hookSettings?.commandSourcePolicy
  const policy = resolveHookCommandSourcePolicy(rawPolicy, {
    hasLocalScript: Boolean(localSetup)
  })

  if (policy === 'local-only') {
    return localSetup ? { source: 'local', command: localSetup } : null
  }

  if (policy === 'run-both' && yamlSetup && localSetup) {
    return { source: 'both', command: `${yamlSetup}\n${localSetup}` }
  }

  if (yamlSetup) {
    return { source: 'yaml', command: yamlSetup }
  }

  return null
}

export function runHook(
  hookName: 'setup' | 'archive',
  cwd: string,
  repo: WorkspaceHookOwner,
  hooksPath?: string,
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget,
  options: { identity?: HookWorkspaceIdentity; timeoutMs?: number; hooks?: OrcaHooks } = {}
  // Failed hooks without an observed exit are unverifiable to the removal gate (#19334).
): Promise<{ success: boolean; output: string; exitCode?: number }> {
  const timeoutMs = options.timeoutMs ?? HOOK_TIMEOUT
  // A caller that already resolved the hooks passes them, so orca.yaml is read once.
  const hooks = options.hooks ?? getEffectiveHooks(repo, hooksPath)
  const script = hooks?.scripts[hookName]

  if (!script) {
    return Promise.resolve({ success: true, output: '' })
  }

  const runtimeTarget = getHookRuntimeTarget(projectRuntime)
  const wslInfo = getHookWslContext(cwd, runtimeTarget)

  if (wslInfo) {
    // WSL hooks need Linux paths for ORCA_* values, including Windows UNC paths.
    const envVars = getSetupEnvVars(repo, cwd, options.identity)
    const wslEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(envVars)) {
      wslEnv[key] = toLinuxPath(value)
    }
    // Forward unattended Git flags to WSL; keep host askpass out of the guest.
    const guardedEnv = promptGuardShellEnv(wslEnv)
    const wslCli = wslHookOrcaCliEnv()
    const guestEnv: Record<string, string> = { ...wslCli.env, ...wslEnv }
    for (const [key, value] of Object.entries(guardedEnv)) {
      if (value !== undefined && (key === 'GIT_TERMINAL_PROMPT' || key === 'GCM_INTERACTIVE')) {
        guestEnv[key] = value
      }
    }

    return runWslProcess({
      distro: wslInfo.distro ?? undefined,
      loginPath: 'preferred',
      script: `${wslCli.scriptPrefix}${script}`,
      // Match native Bash hook semantics; sh would reject Bash-only scripts inside WSL.
      shell: 'bash',
      cwd: wslInfo.linuxPath,
      env: guestEnv,
      timeoutMs
    })
      .then((result) => classifyHookProcessResult(result, { hookName, cwd, timeoutMs }))
      .catch((error: unknown) => hookSpawnFailure(error, { hookName, cwd }))
  }

  const shellHookEnv: NodeJS.ProcessEnv = { ...process.env }
  applyHostHookOrcaCliEnv(shellHookEnv)
  Object.assign(shellHookEnv, getSetupEnvVars(repo, cwd, options.identity))
  dropIncoherentCondaActivationEnv(shellHookEnv)

  return getHookShell().then(
    (shell) =>
      new Promise<HookProcessOutcome>((resolve) => {
        // Settle at the deadline even if the hook traps SIGTERM or keeps running (#19334).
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
          resolve(result)
        }
        // exec ignores detached; spawn creates the process group needed for tree termination.
        let child: ReturnType<typeof spawn>
        try {
          child = spawn(script, {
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
          settle(hookSpawnFailure(error, { hookName, cwd }))
          return
        }
        const stdout = createOutputSink(HOOK_OUTPUT_LIMIT_BYTES)
        const stderr = createOutputSink(HOOK_OUTPUT_LIMIT_BYTES)
        child.stdout?.on('data', (chunk: Buffer | string) => stdout.write(chunk))
        child.stderr?.on('data', (chunk: Buffer | string) => stderr.write(chunk))
        // Unhandled stream errors crash main; retain exit reporting even when output fails.
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
          stream?.on('error', () => {})
        }
        child.on('error', (error) => {
          settle(hookProcessError(error, readSink(stdout), readSink(stderr), { hookName, cwd }))
        })
        child.on('close', (code, signal) => {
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
            void signalProcessTree(child, 'SIGTERM')
            setTimeout(() => {
              void forceTerminateProcessTree(child)
            }, SIGTERM_GRACE_MS).unref?.()
          }, timeoutMs)
        }
      })
  )
}
