import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { FireworksNexusStatus } from '../../shared/agent-accounts/usage-credentials/fireworks-nexus-status'
import type { UsageRateLimitFailureKind } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
import { resolveHiddenProbeCwdAsync, withHiddenProbeCwdRecovery } from '../lib/hidden-probe-cwd'
import { inheritWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { hostShellEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  readNexusCreditStandingCache,
  type FireworksNexusPlanUsage
} from './nexus-credit-standing-cache'
import {
  mapNexusCreditStanding,
  mapNexusHarnesses,
  parseNexusStatusPayload
} from './nexus-status-payload'

const NEXUS_STATUS_ARGS: readonly string[] = ['status', '--json']
const NEXUS_PROBE_TIMEOUT_MS = 10_000
const NEXUS_MAX_OUTPUT_BYTES = 64 * 1024

export type FireworksNexusProbeFailure = {
  status: 'error' | 'unavailable'
  kind: UsageRateLimitFailureKind
  message: string
}

export type FireworksNexusProbe = {
  status: FireworksNexusStatus
  failure: FireworksNexusProbeFailure | null
  planUsage: FireworksNexusPlanUsage
}

export type FireworksNexusProbeOptions = {
  signal?: AbortSignal
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  resolveCwd?: () => string | Promise<string>
  platform?: NodeJS.Platform
  homeDir?: string
  now?: () => number
}

function emptyStatus(
  cliAvailable: boolean,
  failure: FireworksNexusProbeFailure | null
): FireworksNexusStatus {
  return {
    cliAvailable,
    signedIn: false,
    email: null,
    accountId: null,
    keyExpiresAt: null,
    harnesses: [],
    creditStanding: null,
    error: failure?.message ?? null
  }
}

function probeFailure(
  status: FireworksNexusStatus,
  failure: FireworksNexusProbeFailure,
  planUsage: FireworksNexusPlanUsage = { kind: 'missing' }
): FireworksNexusProbe {
  return { status: { ...status, error: failure.message }, failure, planUsage }
}

function resolveHomeDir(options: FireworksNexusProbeOptions, env: NodeJS.ProcessEnv): string {
  if (options.homeDir) {
    return options.homeDir
  }
  const home = readEnvironmentVariable(env, 'HOME') ?? readEnvironmentVariable(env, 'USERPROFILE')
  return home?.trim() || homedir()
}

async function resolveNexusProgram(
  options: FireworksNexusProbeOptions,
  env: NodeJS.ProcessEnv,
  homeDir: string
): Promise<string | null> {
  const platform = options.platform ?? process.platform
  const resolve = options.resolveCommand ?? resolveCommandOnLocalPath
  const onPath = await resolve('nexus', { platform, env })
  if (onPath) {
    return onPath
  }
  if (platform === 'win32') {
    return null
  }
  // install.sh places the CLI under ~/.local/bin; keep working when the login shell omits it.
  const fallback = join(homeDir, '.local', 'bin', 'nexus')
  try {
    await access(fallback, fsConstants.X_OK)
    return fallback
  } catch {
    return null
  }
}

function signedOutFailure(reason: string | undefined): FireworksNexusProbeFailure {
  switch (reason ?? '') {
    case 'rejected':
      return {
        status: 'unavailable',
        kind: 'stale-token',
        message: 'Fireworks Nexus sign-in expired. Run `nexus login` to sign in again.'
      }
    case 'unreachable':
      return {
        status: 'error',
        kind: 'network',
        message: 'Fireworks Nexus could not be reached to check sign-in.'
      }
    case 'key-store-undecryptable':
      return {
        status: 'unavailable',
        kind: 'keychain-unavailable',
        message: 'Fireworks Nexus could not read its stored key. Run `nexus login` again.'
      }
    default:
      return {
        status: 'unavailable',
        kind: 'missing-credentials',
        message: 'Sign in to Fireworks Nexus with `nexus login` to track plan usage.'
      }
  }
}

async function runNexusStatusCommand(
  options: FireworksNexusProbeOptions,
  run: typeof runProcess,
  program: string,
  env: NodeJS.ProcessEnv,
  remainingMs: () => number
) {
  const cwd = await (options.resolveCwd ?? resolveHiddenProbeCwdAsync)()
  return withHiddenProbeCwdRecovery(
    cwd,
    (probeCwd) => {
      const timeoutMs = remainingMs()
      if (timeoutMs <= 0) {
        return Promise.resolve({
          code: null,
          signal: null,
          stdout: '',
          stderr: '',
          timedOut: true
        })
      }
      return run({
        program,
        args: [...NEXUS_STATUS_ARGS],
        env,
        cwd: probeCwd ?? cwd,
        timeoutMs,
        maxOutputBytes: NEXUS_MAX_OUTPUT_BYTES,
        terminationBarrier: true,
        signal: options.signal
      })
    },
    { signal: options.signal }
  )
}

/** Read Nexus sign-in, key expiry, harness routing and plan usage without exposing the stored key. */
export async function probeFireworksNexus(
  options: FireworksNexusProbeOptions = {}
): Promise<FireworksNexusProbe> {
  const deadline = Date.now() + NEXUS_PROBE_TIMEOUT_MS
  const remainingMs = (): number => Math.max(0, deadline - Date.now())
  const timedOut = (): FireworksNexusProbe =>
    probeFailure(emptyStatus(true, null), {
      status: 'error',
      kind: 'network',
      message: 'Fireworks Nexus status timed out.'
    })
  const platform = options.platform ?? process.platform
  const baseEnv = options.resolveEnvironment
    ? await options.resolveEnvironment()
    : await hostShellEnvironment()
  const env: NodeJS.ProcessEnv = { ...baseEnv, ...BACKGROUND_PROBE_NO_INSTALL_ENV }
  inheritWindowsDiscoveryPath(baseEnv, env, platform)
  const homeDir = resolveHomeDir(options, env)
  const program = await resolveNexusProgram(options, env, homeDir)
  const cancelled = (): FireworksNexusProbe =>
    probeFailure(emptyStatus(Boolean(program), null), {
      status: 'error',
      kind: 'usage-unavailable',
      message: 'Fireworks Nexus usage refresh was cancelled.'
    })
  if (options.signal?.aborted) {
    return cancelled()
  }
  if (!program) {
    return probeFailure(emptyStatus(false, null), {
      status: 'unavailable',
      kind: 'cli-unavailable',
      message:
        'Fireworks Nexus usage is unavailable. The `nexus` CLI was not found on this machine.'
    })
  }
  const run = options.runCommand ?? runProcess
  let proc: Awaited<ReturnType<typeof runNexusStatusCommand>>
  try {
    proc = await runNexusStatusCommand(options, run, program, env, remainingMs)
  } catch {
    return probeFailure(emptyStatus(true, null), {
      status: 'error',
      kind: 'usage-unavailable',
      message: 'Fireworks Nexus status could not be read.'
    })
  }
  if (options.signal?.aborted) {
    return cancelled()
  }
  if (proc.timedOut || proc.signal) {
    return timedOut()
  }
  const parsed = parseNexusStatusPayload(proc.stdout)
  if (!parsed) {
    return probeFailure(emptyStatus(true, null), {
      status: 'error',
      kind: 'parse',
      message: 'Fireworks Nexus status could not be read.'
    })
  }
  const signedIn = parsed.auth.signedIn === true
  const status: FireworksNexusStatus = {
    cliAvailable: true,
    signedIn,
    email: signedIn ? parsed.auth.email?.trim() || null : null,
    accountId: signedIn ? parsed.auth.accountId?.trim() || null : null,
    keyExpiresAt: parsed.keyExpiresAt?.trim() || null,
    harnesses: mapNexusHarnesses(parsed.perHarness),
    creditStanding: mapNexusCreditStanding(parsed.creditStanding),
    error: null
  }
  if (!signedIn) {
    return probeFailure(status, signedOutFailure(parsed.auth.reason))
  }
  const cacheBudgetMs = remainingMs()
  if (cacheBudgetMs <= 0) {
    return probeFailure(status, {
      status: 'error',
      kind: 'network',
      message: 'Fireworks Nexus status timed out.'
    })
  }
  const deadlineSignal = AbortSignal.timeout(cacheBudgetMs)
  const cacheSignal = options.signal
    ? AbortSignal.any([options.signal, deadlineSignal])
    : deadlineSignal
  const planUsage = await readNexusCreditStandingCache(homeDir, cacheSignal)
  if (options.signal?.aborted) {
    return cancelled()
  }
  return { status, failure: null, planUsage }
}

export async function readFireworksNexusStatus(
  options: FireworksNexusProbeOptions = {}
): Promise<FireworksNexusStatus> {
  return (await probeFireworksNexus(options)).status
}
