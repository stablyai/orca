import { agyProfileRoutingEnabled } from '../../../../shared/shell/launch/agents/agy-shell-function'
import { profileUsage } from './antigravity-profile-usage'
import type { runProcess } from '@orca/process-host'
import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../../shared/agent-accounts/local-account-runtime'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'
import { runWslProcess } from '../../../wsl/execution/wsl-runner'
import { isWslDistroRunningForBackgroundWork } from '../../../wsl/discovery/wsl-background-distro-gate'
import type { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { AntigravityCredentialSlot } from '../../../antigravity/native-credential-slot'
import * as usageCommand from './antigravity-usage-command'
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
  prepareHostAntigravityRunner,
  type AntigravityVersionProbeResult,
  type HostAntigravityRunner
} from './antigravity-usage-host-program'
import { prepareWslAntigravityRunner } from './antigravity-usage-wsl-program'
import * as response from './antigravity-usage-response'
import {
  ANTIGRAVITY_NO_QUOTA_REASON,
  ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON,
  antigravitySpawnFailureMessage,
  buildMissingAntigravityReadingResult,
  formatAgyErrorForDisplay,
  stderrShowsInteractiveSignIn
} from './antigravity-usage-error'

import * as safety from './antigravity-usage-safety'
export * from './antigravity-usage-safety'

export type AntigravityUsageDependencies = {
  /** Injected so tests exercise the classification without spawning agy. */
  runCommand?: typeof runProcess
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  checkCredentialPresence?: AntigravityCredentialPresenceCheck
  runWslCommand?: WslAntigravityRunner
  isWslDistroRunning?: typeof isWslDistroRunningForBackgroundWork
  platform?: NodeJS.Platform
  now?: () => number
}

export type FetchAntigravityRateLimitsOptions = AntigravityUsageDependencies & {
  beforeUsage?: (target: LocalAccountRuntimeTarget) => Promise<BeforeAntigravityUsageResult>
  signal?: AbortSignal
  /** A WSL target reads the agy installed and signed in inside that distro. */
  target?: LocalAccountRuntimeTarget
  networkProxySettings?: NetworkProxySettings
  /** Revalidate any cached WSL guest proxy snapshot before probing. */
  refreshProxy?: boolean
  explicitRefresh?: boolean
}

type AgyResult = AntigravityVersionProbeResult & { environmentResolved?: boolean }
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
    result = failed(
      antigravitySpawnFailureMessage(error),
      'cli-unavailable',
      (options.now ?? Date.now)()
    )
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
  if (safety.isAntigravityUsageRuntimeUnsupported(runtimeKey)) {
    return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }
  if (options.signal?.aborted) {
    return cancelled(now())
  }
  const command = usageCommand.antigravityCommandName()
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
  let activeSlot: AntigravityCredentialSlot = 'legacy'
  let hostSlotLocation: HostAntigravitySlotLocation | null = null
  const wslDistro = wsl?.wslDistro
  if (wsl) {
    const checkWslDistroRunning = options.isWslDistroRunning ?? isWslDistroRunningForBackgroundWork
    const runWsl: WslAntigravityRunner = (spec) => (options.runWslCommand ?? runWslProcess)(spec)
    // Background quota polling must not start stopped distros; run only in the distro gated here.
    if (!wslDistro || !(await checkWslDistroRunning(wslDistro))) {
      return unavailable(
        `Antigravity usage is not available while ${wslLabel} is not running.`,
        'cli-unavailable',
        now()
      )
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
      ...options,
      command,
      distro: wslDistro,
      runWsl,
      cacheKeyRunner: options.runWslCommand,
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
    if (agyProfileRoutingEnabled()) {
      const { signal, explicitRefresh } = options
      const result = await profileUsage(hostRunner, signal, undefined, explicitRefresh)
      if (result === 'network') {
        return failed('Could not connect to Antigravity.', 'network', now())
      }
      if (result === 'sign-in-hold') {
        // The profile owns this hold and can lift it when its chat succeeds.
        return signInHold(0, now())
      }
      if (result === false) {
        return unavailable(
          'Managed usage requires Antigravity CLI 1.5.22 or later with profile support.',
          'usage-unavailable',
          now()
        )
      }
      if (result) {
        return classifyUsage(result, runtimeKey, now, options.signal)
      }
    }
    const hostBlocked = await checkHostAntigravityUsageCredentials({
      ...hostRunner,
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
      usageCommand.ANTIGRAVITY_VERSION_ARGS,
      usageCommand.ANTIGRAVITY_VERSION_TIMEOUT_MS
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
    detectedVersion = usageCommand.parseAntigravityVersionOutput(versionRun)
  }
  const versionGate = gateAntigravityUsageVersion(detectedVersion, activeSlot, now())
  if (!versionGate.ok) {
    return versionGate.limits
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
  const result = await run(
    usageCommand.antigravityUsageArgsForVersion(versionGate.version),
    usageCommand.ANTIGRAVITY_USAGE_TIMEOUT_MS
  )

  return classifyUsage(result, runtimeKey, now, options.signal, wsl ? wslLabel : undefined)
}
function classifyUsage(
  result: AgyResult,
  runtimeKey: string,
  now: () => number,
  signal?: AbortSignal,
  wslLabel?: string
) {
  if (result.sawModelTurn || response.stdoutShowsModelTurn(result.stdout)) {
    safety.markAntigravityUsageRuntimeUnsupported(runtimeKey)
    return unavailable(ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON, 'usage-unavailable', now())
  }
  const reading = response.parseAntigravityUsageStdout(result.stdout)

  if (signal?.aborted) {
    return cancelled(now())
  }
  if (wslLabel && result.environmentResolved === false) {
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
    return signInHold(usageCommand.ANTIGRAVITY_SIGN_IN_HOLD_RETRY_AT_MS, now())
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

  return response.projectAntigravityUsageLimits(reading, now())
}
