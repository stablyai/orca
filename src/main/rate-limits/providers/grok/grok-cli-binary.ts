import { stat } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../../../lib/background-probe-no-install-env'
import {
  resolveHiddenProbeCwdAsync,
  withHiddenProbeCwdRecovery
} from '../../../lib/hidden-probe-cwd'
import {
  installedManagedAgentCommand,
  launchReleasesPending
} from '../../../managed-agent-cli/managed-agent-cli-registry'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { windowsDiscovery } from '../../../worker-thread-child-process/windows-discovery'
import { inheritWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import { getGrokHome } from './grok-auth'
import { grokHelpListsSubcommand } from './grok-usage-result'

const GROK_HELP_TIMEOUT_MS = 2_000
const GROK_MAX_OUTPUT_BYTES = 64 * 1024
const MISSING_CLI_TTL_MS = 5 * 60 * 1000

export type GrokCliCommandOptions = {
  signal?: AbortSignal
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveCwd?: () => string | Promise<string>
  platform?: NodeJS.Platform
}

export type GrokCapabilities = { usage: boolean; sessions: boolean; models: boolean }

type CachedGrokBinary = {
  program: string
  mtimeMs: number
  size: number
  baseEnv: NodeJS.ProcessEnv
  capabilities: GrokCapabilities
}

export type ResolvedGrokBinary =
  | {
      kind: 'ok'
      program: string
      env: NodeJS.ProcessEnv
      cwd: string
      capabilities: GrokCapabilities
    }
  | { kind: 'missing' }
  | { kind: 'probe-failed' }

let cachedBinary: CachedGrokBinary | null = null
let missingCliUntil = 0

export function resetGrokBinaryCacheForTests(): void {
  cachedBinary = null
  missingCliUntil = 0
}

export function markGrokUsageSubcommandUnsupported(program: string): void {
  if (cachedBinary && cachedBinary.program === program) {
    cachedBinary.capabilities.usage = false
  }
}

export function runGrokSubprocess(
  run: typeof runProcess,
  params: {
    program: string
    args: string[]
    env: NodeJS.ProcessEnv
    cwd: string
    timeoutMs: number
  },
  signal: AbortSignal
) {
  let cwd = params.cwd
  return withHiddenProbeCwdRecovery(
    cwd,
    (nextCwd) => {
      cwd = nextCwd ?? cwd
      return run({
        ...params,
        env: { ...params.env, ...BACKGROUND_PROBE_NO_INSTALL_ENV },
        cwd,
        maxOutputBytes: GROK_MAX_OUTPUT_BYTES,
        terminationBarrier: true,
        signal
      })
    },
    { signal }
  )
}

async function tryCachedBinary(
  cwd: string,
  signal: AbortSignal
): Promise<ResolvedGrokBinary | null> {
  if (!cachedBinary) {
    return null
  }
  const info = await stat(cachedBinary.program).catch(() => null)
  if (signal.aborted) {
    return { kind: 'probe-failed' }
  }
  if (info && info.mtimeMs === cachedBinary.mtimeMs && info.size === cachedBinary.size) {
    return {
      kind: 'ok',
      program: cachedBinary.program,
      env: { ...cachedBinary.baseEnv, GROK_HOME: getGrokHome() },
      cwd,
      capabilities: cachedBinary.capabilities
    }
  }
  cachedBinary = null
  return null
}

export async function resolveGrokBinary(
  options: GrokCliCommandOptions,
  signal: AbortSignal
): Promise<ResolvedGrokBinary> {
  const custom = Boolean(options.runCommand || options.resolveCommand || options.resolveEnvironment)
  const cwd = await (options.resolveCwd ?? resolveHiddenProbeCwdAsync)()
  if (signal.aborted) {
    return { kind: 'probe-failed' }
  }
  const hit = custom ? null : await tryCachedBinary(cwd, signal)
  if (hit) {
    return hit
  }
  if (!custom && missingCliUntil > Date.now()) {
    return { kind: 'missing' }
  }
  const baseEnv = options.resolveEnvironment
    ? await options.resolveEnvironment()
    : await hostShellEnvironment()
  if (signal.aborted) {
    return { kind: 'probe-failed' }
  }
  const env: NodeJS.ProcessEnv = { ...baseEnv, GROK_HOME: getGrokHome() }
  inheritWindowsDiscoveryPath(baseEnv, env, options.platform ?? process.platform)
  const program =
    (await (options.resolveCommand ?? resolveCommandOnLocalPath)('grok', {
      platform: options.platform ?? process.platform,
      env
    })) ?? (custom ? null : installedManagedAgentCommand('grok'))
  if (signal.aborted) {
    return { kind: 'probe-failed' }
  }
  if (!program) {
    if (!custom && !launchReleasesPending()) {
      missingCliUntil = Date.now() + MISSING_CLI_TTL_MS
    }
    return { kind: 'missing' }
  }
  const help = await runGrokSubprocess(
    options.runCommand ?? windowsDiscovery?.runVersion ?? runProcess,
    { program, args: ['--help'], env, cwd, timeoutMs: GROK_HELP_TIMEOUT_MS },
    signal
  )
  if (signal.aborted || help.timedOut || help.signal || help.code !== 0) {
    return { kind: 'probe-failed' }
  }
  const helpOutput = `${help.stdout}\n${help.stderr}`
  const capabilities: GrokCapabilities = {
    usage: grokHelpListsSubcommand(helpOutput, 'usage'),
    sessions: grokHelpListsSubcommand(helpOutput, 'sessions'),
    models: grokHelpListsSubcommand(helpOutput, 'models')
  }
  if (!custom) {
    const info = await stat(program).catch(() => null)
    if (info) {
      cachedBinary = { program, mtimeMs: info.mtimeMs, size: info.size, baseEnv, capabilities }
    }
  }
  return { kind: 'ok', program, env, cwd, capabilities }
}
