import { runProcess } from '@orca/process-host'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, join, relative, resolve } from 'node:path'
import {
  resolveCodexCommandForDelete,
  resolveOpenCodeCommandForDelete
} from '../../codex-cli/command'
import { installedManagedAgentCommand } from '../../managed-agent-cli/managed-agent-cli-registry'
import {
  buildWslExecArgs,
  buildWslLoginShellCommand
} from '../../../shared/shell/wsl/wsl-login-shell-command'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { errorMessage } from '../../../shared/errors/error-message'
import { resolveWslExecutablePathAsync } from '../../wsl/execution/wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from '../../wsl/execution/wsl-interop-spawn-directory'
import { signalWslDistroLaunched } from '../../wsl/discovery/wsl-distro-launch-signal'
import { deleteEnvKeys } from '../../../shared/runtime/install-sibling-require'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'

const CLI_TIMEOUT_MS = 60_000
const WSL_CLI_TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 64 * 1024

export const CODEX_DELETE_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Reject leading dashes, whitespace, NUL, and shell/path characters to block flag injection.
export const OPENCODE_DELETE_SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/

export type SessionDeleteCliResult =
  | { outcome: 'deleted' }
  | { outcome: 'not-found' }
  | { outcome: 'failed'; error: string }

/** Permanently delete a Codex rollout through its own CLI, on this host or inside a WSL distro. */
export async function deleteCodexSessionWithCli(args: {
  homePath: string
  sessionId: string
  wslDistro?: string
  signal?: AbortSignal
}): Promise<SessionDeleteCliResult> {
  args.signal?.throwIfAborted()
  if (!CODEX_DELETE_SESSION_ID_PATTERN.test(args.sessionId)) {
    return { outcome: 'failed', error: 'Invalid Codex session ID.' }
  }
  const defaultStore =
    !args.wslDistro &&
    normalizeRuntimePathForLocalPlatform(resolve(args.homePath), process.platform) ===
      normalizeRuntimePathForLocalPlatform(resolve(join(homedir(), '.codex')), process.platform)
  return runDeleteCli({
    agent: 'codex',
    sessionId: args.sessionId,
    nativeEnv: defaultStore ? {} : { CODEX_HOME: args.homePath },
    clearInheritedEnv: defaultStore ? ['CODEX_HOME'] : [],
    signal: args.signal,
    ...(args.wslDistro ? { wsl: { distro: args.wslDistro, homePath: args.homePath } } : {})
  })
}

/** Delete an OpenCode session and its children through the OpenCode CLI. */
export async function deleteOpenCodeSessionWithCli(args: {
  dbPath: string
  sessionId: string
  wslDistro?: string
}): Promise<SessionDeleteCliResult> {
  if (!OPENCODE_DELETE_SESSION_ID_PATTERN.test(args.sessionId)) {
    return { outcome: 'failed', error: 'Invalid OpenCode session ID.' }
  }
  const dataDir = dirnameOf(args.dbPath)
  const xdgDataHome = dataDir ? dirnameOf(dataDir) : ''
  const defaultStore =
    !args.wslDistro &&
    normalizeRuntimePathForLocalPlatform(resolve(args.dbPath), process.platform) ===
      normalizeRuntimePathForLocalPlatform(
        resolve(join(homedir(), '.local', 'share', 'opencode', 'opencode.db')),
        process.platform
      )
  return runDeleteCli({
    agent: 'opencode',
    sessionId: args.sessionId,
    nativeEnv: defaultStore
      ? {}
      : {
          OPENCODE_DB: args.dbPath,
          ...(xdgDataHome ? { XDG_DATA_HOME: xdgDataHome } : {})
        },
    clearInheritedEnv: defaultStore ? ['OPENCODE_DB', 'XDG_DATA_HOME'] : [],
    standalone: !defaultStore,
    ...(args.wslDistro ? { wsl: { distro: args.wslDistro, dbPath: args.dbPath } } : {})
  })
}

async function isManagedOpenCode(program: string): Promise<boolean> {
  const managed = installedManagedAgentCommand('opencode2')
  if (!managed || program === managed) {
    return program === managed
  }
  // The installer may hard-link or copy opencode2 beside opencode.
  try {
    const [folder, executable] = await Promise.all([realpath(dirname(managed)), realpath(program)])
    const name = relative(folder, executable)
    const suffix = extname(managed)
    return name === `opencode${suffix}` || name === `opencode2${suffix}`
  } catch {
    return false
  }
}

async function runDeleteCli(args: {
  agent: 'codex' | 'opencode'
  sessionId: string
  nativeEnv: Record<string, string>
  clearInheritedEnv?: readonly string[]
  standalone?: boolean
  signal?: AbortSignal
  wsl?: { distro: string; homePath?: string; dbPath?: string }
}): Promise<SessionDeleteCliResult> {
  args.signal?.throwIfAborted()
  const result = args.wsl
    ? await runWslDelete(args)
    : await runNativeDelete(
        args.agent,
        args.sessionId,
        args.nativeEnv,
        args.clearInheritedEnv,
        args.standalone,
        args.signal
      )
  args.signal?.throwIfAborted()
  return classifySessionDeleteResult(result)
}

async function runNativeDelete(
  agent: 'codex' | 'opencode',
  sessionId: string,
  env: Record<string, string>,
  clearInheritedEnv: readonly string[] = [],
  standalone = false,
  signal?: AbortSignal
): Promise<{ code: number | null; output: string; timedOut: boolean; spawnError?: string }> {
  const program =
    agent === 'codex'
      ? await resolveCodexCommandForDelete()
      : await resolveOpenCodeCommandForDelete()
  if (!program) {
    return { code: null, output: '', timedOut: false, spawnError: 'OpenCode CLI not found.' }
  }
  // Orca's copy must not leave its background service running from the release folder.
  const privateServer = standalone || (agent === 'opencode' && (await isManagedOpenCode(program)))
  signal?.throwIfAborted()
  const childEnv = buildNativeDeleteEnv(process.env, env, clearInheritedEnv)
  if (agent === 'opencode') {
    const overlay = readEnvironmentVariable(childEnv, 'ORCA_OPENCODE_CONFIG_DIR')
    if (overlay && readEnvironmentVariable(childEnv, 'OPENCODE_CONFIG_DIR') === overlay) {
      // OpenCode 2 may start the shared service for session delete. Give it the host config.
      deleteEnvKeys(childEnv, ['OPENCODE_CONFIG_DIR'])
      const source = readEnvironmentVariable(childEnv, 'ORCA_OPENCODE_SOURCE_CONFIG_DIR')
      if (source) {
        childEnv.OPENCODE_CONFIG_DIR = source
      }
    }
    deleteEnvKeys(childEnv, ['ORCA_OPENCODE_CONFIG_DIR', 'ORCA_OPENCODE_SOURCE_CONFIG_DIR'])
  }
  try {
    const result = await runProcess(
      {
        program,
        args: deleteArgs(agent, sessionId, privateServer),
        env: childEnv,
        timeoutMs: CLI_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        signal
      },
      'tail'
    )
    return {
      code: result.code,
      output: `${result.stdout}\n${result.stderr}`.trim(),
      timedOut: result.timedOut
    }
  } catch (error) {
    signal?.throwIfAborted()
    return {
      code: null,
      output: '',
      timedOut: false,
      spawnError: errorMessage(error)
    }
  }
}

async function runWslDelete(args: {
  agent: 'codex' | 'opencode'
  sessionId: string
  signal?: AbortSignal
  wsl?: { distro: string; homePath?: string; dbPath?: string }
}): Promise<{ code: number | null; output: string; timedOut: boolean; spawnError?: string }> {
  const wsl = args.wsl!
  const target = args.agent === 'codex' ? wsl.homePath : wsl.dbPath
  if (!target) {
    return { code: null, output: '', timedOut: false, spawnError: 'Missing WSL session store.' }
  }
  const command = buildWslDeleteShellCommand(args.agent, target, args.sessionId)
  try {
    const result = await runProcess(
      {
        program: await resolveWslExecutablePathAsync(),
        args: buildWslExecArgs(wsl.distro, ['sh', '-c', buildWslLoginShellCommand(command)]),
        cwd: await resolveWslInteropSpawnCwdAsync(),
        env: { ...process.env, WSL_UTF8: '1' },
        timeoutMs: WSL_CLI_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        signal: args.signal
      },
      'tail'
    )
    signalWslDistroLaunched(wsl.distro)
    return {
      code: result.code,
      output: `${result.stdout}\n${result.stderr}`.trim(),
      timedOut: result.timedOut
    }
  } catch (error) {
    args.signal?.throwIfAborted()
    return {
      code: null,
      output: '',
      timedOut: false,
      spawnError: errorMessage(error)
    }
  }
}

export function buildWslDeleteShellCommand(
  agent: 'codex' | 'opencode',
  target: string,
  sessionId: string
): string {
  const quotedArgs = deleteArgs(agent, sessionId, true).map(quotePosixShell).join(' ')
  if (agent === 'codex') {
    return `CODEX_HOME=${quotePosixShell(target)} codex ${quotedArgs}`
  }
  const xdgDataHome = dirnameOf(dirnameOf(target))
  const assignments = [
    `OPENCODE_DB=${quotePosixShell(target)}`,
    ...(xdgDataHome ? [`XDG_DATA_HOME=${quotePosixShell(xdgDataHome)}`] : [])
  ].join(' ')
  return `if command -v opencode2 >/dev/null 2>&1; then ${assignments} opencode2 ${quotedArgs}; else ${assignments} opencode ${quotedArgs}; fi`
}

export function deleteArgs(
  agent: 'codex' | 'opencode',
  sessionId: string,
  standalone: boolean
): string[] {
  return agent === 'codex'
    ? ['--no-daemon', 'delete', '--force', sessionId]
    : ['session', 'delete', sessionId, ...(standalone ? ['--standalone'] : [])]
}

export function classifySessionDeleteResult(result: {
  code: number | null
  output: string
  timedOut: boolean
  spawnError?: string
}): SessionDeleteCliResult {
  if (result.spawnError) {
    return { outcome: 'failed', error: result.spawnError }
  }
  if (result.timedOut) {
    return { outcome: 'failed', error: 'Session delete command timed out.' }
  }
  if (result.code === 0) {
    return { outcome: 'deleted' }
  }
  if (
    result.output.includes('No active or archived session found matching') ||
    result.output.includes('Session not found')
  ) {
    return { outcome: 'not-found' }
  }
  return {
    outcome: 'failed',
    error: result.output || `Session delete command exited with code ${String(result.code)}.`
  }
}

/** Build the native delete child env, matching Windows env keys case-insensitively. */
export function buildNativeDeleteEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: Record<string, string>,
  clearInheritedEnv: readonly string[],
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = { ...baseEnv }
  const caseInsensitive = platform === 'win32'
  const normalize = (key: string) => (caseInsensitive ? key.toUpperCase() : key)
  const keysToClear = new Set(clearInheritedEnv.map(normalize))
  const overrideKeys = caseInsensitive ? new Set(Object.keys(overrides).map(normalize)) : null

  for (const key of Object.keys(childEnv)) {
    const normalized = normalize(key)
    if (keysToClear.has(normalized) || overrideKeys?.has(normalized)) {
      delete childEnv[key]
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (!keysToClear.has(normalize(key))) {
      childEnv[key] = value
    }
  }
  return childEnv
}

function dirnameOf(path: string): string {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return separator > 0 ? path.slice(0, separator) : ''
}
