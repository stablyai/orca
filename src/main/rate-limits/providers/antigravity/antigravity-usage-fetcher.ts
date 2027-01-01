import type { runProcess } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '#shared/agent-accounts/local-account-runtime'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'
import { runWslProcess } from '../../../wsl/execution/wsl-runner'
import { mayStartWslExec } from '../../../wsl/discovery/wsl-background-exec-gate'
import { isWslDistroRefusal } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { stoppedWslUsageReason } from '../../../wsl/discovery/wsl-stopped-usage-read'
import { wslDistroUnverifiableMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityCredentialSlot } from '../../../antigravity/credentials/native-credential-slot'
import {
  ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS,
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  ANTIGRAVITY_VERSION_ARGS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS,
  antigravityCommandName,
  antigravityUsageArgsForVersion,
  parseAntigravityVersionOutput
} from './antigravity-usage-command'
import {
  antigravityUsageCancelled as cancelled,
  antigravityUsageFailed as failed,
  antigravityUsageSignInHold as signInHold,
  antigravityUsageTimedOut as timedOut,
  antigravityUsageUnavailable as unavailable,
  checkAntigravityBeforeUsageGate,
  checkHostAntigravityUsageCredentials,
  checkWslAntigravityUsageCredentials,
  gateAntigravityUsageVersion,
  wslLoginEnvUnavailable,
  type AntigravityCredentialPresenceCheck,
  type BeforeAntigravityUsageResult,
  type HostAntigravitySlotLocation,
  type WslAntigravityRunner
} from './antigravity-usage-credential-gate'
import {
  cachedHostAntigravityVersion,
  prepareHostAntigravityRunner,
  type HostAntigravityRunner
} from './antigravity-usage-host-program'
import { installedManagedAgentCommand } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { hostShellEnvironmentRevision } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { prepareWslAntigravityRunner } from './antigravity-usage-wsl-program'
import {
  parseAntigravityUsageStdout,
  projectAntigravityUsageLimits,
  stdoutShowsModelTurn
} from './antigravity-usage-response'
import {
  ANTIGRAVITY_NO_QUOTA_REASON,
  ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON,
  antigravitySpawnFailureMessage,
  buildMissingAntigravityReadingResult,
  formatAgyErrorForDisplay,
  stderrShowsInteractiveSignIn
} from './antigravity-usage-error'
import type { AntigravityUsageProxySettings } from './antigravity-usage-proxy-env'

// Unsupported /usage spends quota; latch per runtime, program and version so a newer copy is not blocked.
const unsupportedUsageRuntimes = new Set<string>()
type LatchedHostUsageVerdict = {
  program: string
  version: string
  managedCommand: string | null
  shellEnvRevision: number
}
const latchedHostUsageVerdicts = new Map<string, LatchedHostUsageVerdict>()
const unsupportedUsageKey = (runtimeKey: string, program?: string, version?: string | null) =>
  program || version ? `${runtimeKey}\0${program ?? ''}\0${version ?? ''}` : runtimeKey

export const isAntigravityUsageRuntimeUnsupported = (
  runtimeKey: string,
  program?: string,
  version?: string | null
): boolean => unsupportedUsageRuntimes.has(unsupportedUsageKey(runtimeKey, program, version))

export const markAntigravityUsageRuntimeUnsupported = (
  runtimeKey: string,
  program?: string,
  version?: string | null
): void => {
  unsupportedUsageRuntimes.add(unsupportedUsageKey(runtimeKey, program, version))
  if (program && version) {
    latchedHostUsageVerdicts.set(runtimeKey, {
      program,
      version,
      managedCommand: installedManagedAgentCommand('antigravity'),
      shellEnvRevision: hostShellEnvironmentRevision()
    })
  }
}

export type AntigravityUsageDependencies = {
  /** Injected so tests exercise the classification without spawning agy. */
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  checkCredentialPresence?: AntigravityCredentialPresenceCheck
  runWslCommand?: WslAntigravityRunner
  stoppedReason?: typeof stoppedWslUsageReason
  platform?: NodeJS.Platform
  now?: () => number
}

export type FetchAntigravityRateLimitsOptions = AntigravityUsageDependencies & {
  beforeUsage?: (target: LocalAccountRuntimeTarget) => Promise<BeforeAntigravityUsageResult>
  signal?: AbortSignal
  /** A WSL target reads the agy installed and signed in inside that distro. */
  target?: LocalAccountRuntimeTarget
  networkProxySettings?: AntigravityUsageProxySettings
  /** Explicit user refresh: revalidate any cached WSL guest proxy snapshot before probing. */
  refreshProxy?: boolean
}

type AgyResult = Pick<ProcessResult, 'code' | 'stdout' | 'stderr' | 'timedOut'> & {
  signal?: ProcessResult['signal']
  environmentResolved?: boolean
  proxyError?: string
  sawModelTurn?: boolean
}
type AgyRun = (args: readonly string[], timeoutMs: number) => Promise<AgyResult>

// Read agy’s weekly Antigravity pools, not Gemini’s 60-minute per-model quota mislabeled as Antigravity (#9122,#22511); no Gemini CLI dependency.
// Run on execution owner’s machine; caller must not query local agy for a remote workspace.
export async function fetchAntigravityRateLimits(
  options: FetchAntigravityRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  let target = options.target ?? { runtime: 'host', wslDistro: null }
  let result: ProviderRateLimits
  try {
    if (target.runtime === 'wsl' && !target.wslDistro) {
      // Name the real default (registry DefaultDistribution), not the first listed distro.
      const defaultDistro = await resolveWslDefaultDistro()
      target = {
        ...target,
        wslDistro: defaultDistro === UNRESOLVED_WSL_DEFAULT ? null : defaultDistro
      }
    }
    result = await readAntigravityUsage(options, target)
  } catch (error) {
    const at = (options.now ?? Date.now)()
    result = isWslDistroRefusal(error)
      ? unavailable(error.message, 'cli-unavailable', at)
      : failed(antigravitySpawnFailureMessage(error), 'cli-unavailable', at)
  }
  return {
    ...result,
    usageMetadata: { ...result.usageMetadata, authProvenance: localAccountRuntimeTargetKey(target) }
  }
}

async function readAntigravityUsage(
  options: FetchAntigravityRateLimitsOptions,
  target: LocalAccountRuntimeTarget
): Promise<ProviderRateLimits> {
  const wsl = target.runtime === 'wsl' ? target : null
  const runtimeKey = localAccountRuntimeTargetKey(target)
  const now = options.now ?? Date.now
  if (wsl && unsupportedUsageRuntimes.has(runtimeKey)) {
    return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }
  if (!wsl) {
    const latched = latchedHostUsageVerdicts.get(runtimeKey)
    if (
      latched &&
      installedManagedAgentCommand('antigravity') === latched.managedCommand &&
      hostShellEnvironmentRevision() === latched.shellEnvRevision &&
      (await cachedHostAntigravityVersion(
        latched.program,
        options.platform,
        options.runCommand
      )) === latched.version &&
      isAntigravityUsageRuntimeUnsupported(runtimeKey, latched.program, latched.version)
    ) {
      return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
    }
  }
  if (options.signal?.aborted) {
    return cancelled(now())
  }
  const command = antigravityCommandName()
  const wslLabel = `WSL (${wsl?.wslDistro ?? 'default distro'})`
  const location = wsl ? `in ${wslLabel}` : 'on this machine'
  const notFound = (): ProviderRateLimits =>
    unavailable(
      `Antigravity usage is not available. The Antigravity CLI (\`${command}\`) was not found ${location}.`,
      'cli-unavailable',
      now()
    )

  let run: AgyRun
  let runWslVersion: AgyRun | null = null
  let verifyVersion: HostAntigravityRunner['verifyVersion'] | null = null
  let hostProgram: string | undefined
  let activeSlot: AntigravityCredentialSlot = 'legacy'
  let hostSlotLocation: HostAntigravitySlotLocation | null = null
  const wslDistro = wsl?.wslDistro
  if (wsl) {
    const runWsl: WslAntigravityRunner = (spec) =>
      (options.runWslCommand ?? runWslProcess)({
        ...spec,
        canStart: () => mayStartWslExec(wslDistro)
      })
    // Background quota polling must not start stopped distros; run only in the distro gated here.
    if (!wslDistro) {
      return unavailable(wslDistroUnverifiableMessage('default distro'), 'cli-unavailable', now())
    }
    const stoppedReason = await (options.stoppedReason ?? stoppedWslUsageReason)(wslDistro)
    if (stoppedReason) {
      return unavailable(stoppedReason, 'cli-unavailable', now())
    }
    const wslBlocked = await checkWslAntigravityUsageCredentials({
      distro: wslDistro,
      wslLabel,
      runWsl,
      onSlot: (slot) => {
        activeSlot = slot
      },
      signal: options.signal,
      now
    })
    if (wslBlocked) {
      return wslBlocked
    }
    const wslRunner = prepareWslAntigravityRunner({
      command,
      distro: wslDistro,
      runWsl,
      cacheKeyRunner: options.runWslCommand,
      resolveEnvironment: options.resolveEnvironment,
      networkProxySettings: options.networkProxySettings,
      refreshProxy: options.refreshProxy,
      platform: options.platform,
      signal: options.signal,
      now
    })
    run = wslRunner.runUsage
    runWslVersion = wslRunner.runVersion
  } else {
    const hostRunner = await prepareHostAntigravityRunner(command, options)
    if (options.signal?.aborted) {
      return cancelled(now())
    }
    if (!hostRunner) {
      return notFound()
    }
    const cachedVersion = hostRunner.program
      ? await cachedHostAntigravityVersion(hostRunner.program, options.platform, options.runCommand)
      : null
    if (
      cachedVersion &&
      isAntigravityUsageRuntimeUnsupported(runtimeKey, hostRunner.program, cachedVersion)
    ) {
      return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
    }
    const hostBlocked = await checkHostAntigravityUsageCredentials({
      homePath: hostRunner.homePath,
      env: hostRunner.env,
      platform: hostRunner.platform,
      checkCredentialPresence: options.checkCredentialPresence,
      onSlot: (slot, keyringBypassed) => {
        activeSlot = slot
        hostSlotLocation = {
          userHome: hostRunner.homePath,
          keyringBypassed,
          env: hostRunner.env,
          platform: hostRunner.platform
        }
      },
      signal: options.signal,
      now
    })
    if (hostBlocked) {
      return hostBlocked
    }
    run = hostRunner.run
    verifyVersion = hostRunner.verifyVersion
    hostProgram = hostRunner.program
  }
  if (options.signal?.aborted) {
    return cancelled(now())
  }

  let detectedVersion: string | null = null
  if (verifyVersion) {
    const check = await verifyVersion()
    if (options.signal?.aborted) {
      return cancelled(now())
    }
    detectedVersion = check.version
  } else {
    // WSL runs cannot cheaply stat the guest binary; recheck before spending quota on /usage.
    const versionRun = await (runWslVersion ?? run)(
      ANTIGRAVITY_VERSION_ARGS,
      ANTIGRAVITY_VERSION_TIMEOUT_MS
    )
    if (options.signal?.aborted) {
      return cancelled(now())
    }
    if (versionRun.timedOut) {
      return timedOut(now())
    }
    // Exit 127 proves absence only after the guest login PATH was resolved.
    if (wsl && versionRun.code === 127) {
      return versionRun.environmentResolved === false
        ? wslLoginEnvUnavailable(wslLabel, now())
        : notFound()
    }
    detectedVersion = parseAntigravityVersionOutput(versionRun)
  }
  const versionGate = gateAntigravityUsageVersion(detectedVersion, activeSlot, now())
  if (!versionGate.ok) {
    return versionGate.limits
  }
  if (isAntigravityUsageRuntimeUnsupported(runtimeKey, hostProgram, versionGate.version)) {
    return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }

  const beforeBlocked = await checkAntigravityBeforeUsageGate({
    beforeResult: options.beforeUsage ? await options.beforeUsage(target) : undefined,
    detectedVersion: versionGate.version,
    hostSlotLocation,
    signal: options.signal,
    now
  })
  if (beforeBlocked) {
    return beforeBlocked
  }
  const startedAt = now()
  const result = await run(
    antigravityUsageArgsForVersion(versionGate.version),
    ANTIGRAVITY_USAGE_TIMEOUT_MS
  )

  const reading = parseAntigravityUsageStdout(result.stdout)
  // Check valid reading before model-turn evidence (even on timeout/abort) so a billed turn latches unsupported immediately.
  if (!reading && (result.sawModelTurn || stdoutShowsModelTurn(result.stdout))) {
    markAntigravityUsageRuntimeUnsupported(
      runtimeKey,
      wsl ? undefined : hostProgram,
      wsl ? undefined : versionGate.version
    )
    return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }
  if (options.signal?.aborted) {
    return cancelled(now())
  }
  if (wsl && result.environmentResolved === false) {
    return wslLoginEnvUnavailable(wslLabel, now())
  }
  if (result.proxyError) {
    return failed(result.proxyError, 'network', now())
  }
  // A completed browser sign-in still yields a reading; only a failed read holds future polls.
  if (
    !reading &&
    (result.timedOut || result.code !== 0) &&
    stderrShowsInteractiveSignIn(result.stderr)
  ) {
    return signInHold(ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS, now())
  }
  if (result.timedOut) {
    return timedOut(now())
  }
  if (!reading) {
    return buildMissingAntigravityReadingResult(result, now())
  }

  if (reading.buckets.length === 0) {
    return unavailable(
      formatAgyErrorForDisplay(reading.emptyQuotaNote ?? '') ?? ANTIGRAVITY_NO_QUOTA_REASON,
      'usage-unavailable',
      now()
    )
  }

  return projectAntigravityUsageLimits(reading, startedAt)
}
