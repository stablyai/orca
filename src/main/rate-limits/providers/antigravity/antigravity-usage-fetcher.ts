import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../../shared/agent-accounts/local-account-runtime'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { buildWslExecArgs } from '../../../../shared/shell/wsl/wsl-login-shell-command'
import { initializeAntigravityAcp } from '../../../antigravity/antigravity-acp-runtime-probe'
import type { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import { isWslDistroRunningForBackgroundWork } from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'
import { resolveWslExecutablePathAsync } from '../../../wsl/execution/wsl-executable-path'
import { getWslGuestEnvironment } from '../../../wsl/execution/wsl-guest-environment'
import {
  ANTIGRAVITY_ACP_ARGS,
  ANTIGRAVITY_ACP_QUOTA_METHOD,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_TIMEOUT_MS,
  antigravityCommandName
} from './antigravity-usage-command'
import {
  antigravitySpawnFailureMessage,
  antigravityUsageFailed,
  antigravityUsageUnavailable,
  classifyAntigravityAcpQuotaError,
  UNSUPPORTED_ACP_QUOTA_REASON
} from './antigravity-usage-error'
import {
  clearHostAntigravityAcpQuotaUnadvertised,
  definedEnv,
  isHostAntigravityAcpQuotaUnadvertised,
  markHostAntigravityAcpQuotaUnadvertised,
  prepareHostAntigravityAcpLaunch
} from './antigravity-usage-host-program'
import {
  antigravitySupportsAcpQuota,
  parseAntigravityAcpQuotaResponse
} from './antigravity-usage-response'

const WSL_ENV_PROBE_BUDGET_MS = 4_000

export type AntigravityUsageDependencies = {
  resolveCommand?: typeof resolveCommandOnLocalPath
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  platform?: NodeJS.Platform
  now?: () => number
}

export type FetchAntigravityRateLimitsOptions = AntigravityUsageDependencies & {
  signal?: AbortSignal
  /** A WSL target reads the agy installed and signed in inside that distro. */
  target?: LocalAccountRuntimeTarget
  networkProxySettings?: NetworkProxySettings
}

type PreparedAcpProbe = {
  command: string
  args: string[]
  env: Record<string, string>
  envToDelete: string[]
  hostFingerprint: string | null
  wslEnvironmentResolved: boolean
}

function withAuthProvenance(
  result: ProviderRateLimits,
  target: LocalAccountRuntimeTarget
): ProviderRateLimits {
  return {
    ...result,
    usageMetadata: {
      ...result.usageMetadata,
      authProvenance: localAccountRuntimeTargetKey(target)
    }
  }
}

async function runAntigravityAcpQuotaProbe(
  probe: PreparedAcpProbe,
  options: {
    signal?: AbortSignal
    wslLabel: string | null
    notFound: () => ProviderRateLimits
    now: () => number
  }
): Promise<ProviderRateLimits> {
  const { signal, wslLabel, notFound, now } = options
  let unadvertised = false
  let rawQuota: unknown
  try {
    await initializeAntigravityAcp(
      () => ({
        command: probe.command,
        args: probe.args,
        env: probe.env,
        envToDelete: probe.envToDelete
      }),
      ANTIGRAVITY_USAGE_TIMEOUT_MS,
      signal,
      async (connection, initialized) => {
        if (!antigravitySupportsAcpQuota(initialized)) {
          unadvertised = true
          return
        }
        rawQuota = await connection.requestSessionFreeExtension(
          ANTIGRAVITY_ACP_QUOTA_METHOD,
          { refresh: true },
          ANTIGRAVITY_USAGE_TIMEOUT_MS
        )
      }
    )
  } catch (error) {
    return classifyAntigravityAcpQuotaError(error, {
      wslLabel,
      wslEnvironmentResolved: probe.wslEnvironmentResolved,
      hostFingerprint: probe.hostFingerprint,
      notFound,
      now
    })
  }

  if (unadvertised) {
    markHostAntigravityAcpQuotaUnadvertised(probe.hostFingerprint)
    return antigravityUsageUnavailable(UNSUPPORTED_ACP_QUOTA_REASON, 'usage-unavailable', now())
  }
  clearHostAntigravityAcpQuotaUnadvertised(probe.hostFingerprint)

  const reading = parseAntigravityAcpQuotaResponse(rawQuota, now())
  if (!reading) {
    return antigravityUsageFailed(
      'Antigravity usage is not available. The Antigravity ACP server returned an unexpected quota response.',
      'parse',
      now()
    )
  }
  if (!reading.supported) {
    return antigravityUsageUnavailable(
      'Antigravity usage is not available for this account’s authentication method.',
      'usage-unavailable',
      now()
    )
  }
  if (reading.buckets.length === 0) {
    return antigravityUsageUnavailable(
      'Antigravity usage is not available. agy reported no quota for this account.',
      'usage-unavailable',
      now()
    )
  }

  return {
    provider: 'antigravity',
    session: reading.session,
    weekly: reading.weekly,
    ...(reading.monthly ? { monthly: reading.monthly } : {}),
    buckets: reading.buckets.map(({ id: _id, ...bucket }) => bucket),
    updatedAt: reading.checkedAtMs,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      lastSuccessfulSource: 'cli',
      credentialSource: 'antigravity-acp'
    }
  }
}

// Read Antigravity quota strictly over ACP (`_antigravity/quota`) without invoking `agy -p` or calling Google APIs directly.
// Run on execution owner’s machine; caller must not query local agy for a remote workspace.
export async function fetchAntigravityRateLimits(
  options: FetchAntigravityRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  let target = options.target ?? { runtime: 'host', wslDistro: null }
  try {
    if (target.runtime === 'wsl' && !target.wslDistro) {
      // Name the real default (registry DefaultDistribution), not the first listed distro.
      const defaultDistro = await resolveWslDefaultDistro()
      target = {
        ...target,
        wslDistro: defaultDistro === UNRESOLVED_WSL_DEFAULT ? null : defaultDistro
      }
    }
    const wsl = target.runtime === 'wsl' ? target : null
    const command = antigravityCommandName()
    const wslLabel = wsl ? `WSL (${wsl.wslDistro ?? 'default distro'})` : null
    const location = wslLabel ? `in ${wslLabel}` : 'on this machine'
    const notFound = (): ProviderRateLimits =>
      antigravityUsageUnavailable(
        `Antigravity usage is not available. The Antigravity CLI (\`${command}\`) was not found ${location}.`,
        'cli-unavailable',
        now()
      )

    let probe: PreparedAcpProbe
    if (wsl) {
      const wslDistro = wsl.wslDistro
      // Background quota polling must not start stopped distros; run only in the distro gated here.
      if (!wslDistro || !(await isWslDistroRunningForBackgroundWork(wslDistro))) {
        return withAuthProvenance(
          antigravityUsageUnavailable(
            `Antigravity usage is not available while ${wslLabel} is not running.`,
            'cli-unavailable',
            now()
          ),
          target
        )
      }
      const [guestEnv, wslExecutable] = await Promise.all([
        getWslGuestEnvironment(wslDistro, WSL_ENV_PROBE_BUDGET_MS),
        resolveWslExecutablePathAsync()
      ])
      const guestArgv = guestEnv
        ? [
            guestEnv.envBinary,
            `PATH=${guestEnv.path}`,
            `HOME=${guestEnv.home}`,
            command,
            ...ANTIGRAVITY_ACP_ARGS
          ]
        : [command, ...ANTIGRAVITY_ACP_ARGS]
      const wslEnv: NodeJS.ProcessEnv = { ...process.env, ...ANTIGRAVITY_PROBE_ENV, WSL_UTF8: '1' }
      addWslEnvKeys(wslEnv, Object.keys(ANTIGRAVITY_PROBE_ENV))
      probe = {
        command: wslExecutable,
        args: buildWslExecArgs(wslDistro, guestArgv),
        env: definedEnv(wslEnv),
        envToDelete: [],
        hostFingerprint: null,
        wslEnvironmentResolved: guestEnv !== null
      }
    } else {
      const hostLaunch = await prepareHostAntigravityAcpLaunch(command, options)
      if (!hostLaunch) {
        return withAuthProvenance(notFound(), target)
      }
      if (isHostAntigravityAcpQuotaUnadvertised(hostLaunch.fingerprint)) {
        return withAuthProvenance(
          antigravityUsageUnavailable(UNSUPPORTED_ACP_QUOTA_REASON, 'usage-unavailable', now()),
          target
        )
      }
      probe = {
        command: hostLaunch.command,
        args: hostLaunch.args,
        env: hostLaunch.env,
        envToDelete: hostLaunch.envToDelete,
        hostFingerprint: hostLaunch.fingerprint,
        wslEnvironmentResolved: true
      }
    }

    return withAuthProvenance(
      await runAntigravityAcpQuotaProbe(probe, {
        signal: options.signal,
        wslLabel,
        notFound,
        now
      }),
      target
    )
  } catch (error) {
    return withAuthProvenance(
      antigravityUsageFailed(antigravitySpawnFailureMessage(error), 'cli-unavailable', now()),
      target
    )
  }
}
