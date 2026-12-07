import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  normalizePrWatchSettings,
  type PrWatchSettings
} from '../../../../../shared/settings/pr-watch-settings'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { runtimeChatPermissionSetting } from './web-preference-normalization'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'

let consent:
  | { owner: string | null; value: boolean | undefined; prWatch?: PrWatchSettings }
  | undefined

export function publish(
  environment: StoredWebRuntimeEnvironment,
  settings: Partial<GlobalSettings>
): void {
  const owner = zcodePlanSiteOwner(environment)
  if (owner === zcodePlanSiteOwner(requireActiveEnvironmentOrNull())) {
    consent = {
      owner,
      value:
        typeof settings.nativeChatAutoContinueAfterUsageLimit === 'boolean'
          ? settings.nativeChatAutoContinueAfterUsageLimit
          : undefined,
      prWatch: settings.prWatch
        ? normalizePrWatchSettings(settings.prWatch, settings.nativeChatCiResultLines)
        : undefined
    }
  }
}

export function project(settings: GlobalSettings): GlobalSettings {
  const environment = requireActiveEnvironmentOrNull()
  const owned = consent?.owner === zcodePlanSiteOwner(environment) ? consent : undefined
  return {
    ...settings,
    nativeChatAutoContinueAfterUsageLimit: owned?.value,
    ...(owned?.prWatch
      ? { prWatch: owned.prWatch, nativeChatCiResultLines: owned.prWatch.mode !== 'off' }
      : {})
  }
}

export async function call<T>(
  environment: StoredWebRuntimeEnvironment,
  method: string,
  params?: unknown
): Promise<T> {
  const response = await callEnvironmentEnvelope<T>(
    environment.id,
    method,
    params,
    15_000,
    environment.pairingRevision ?? environment.createdAt
  )
  if (!response.ok) {
    throw Object.assign(new Error(response.error.message), { code: response.error.code })
  }
  return response.result
}

export async function updates(
  settings: Partial<GlobalSettings>,
  environment: StoredWebRuntimeEnvironment
): Promise<Partial<GlobalSettings>> {
  const result: Partial<GlobalSettings> = runtimeChatPermissionSetting(settings, false)
  if (
    settings.prWatch &&
    consent?.owner === zcodePlanSiteOwner(environment) &&
    consent.prWatch !== undefined
  ) {
    const { mode, events, upgradeTipDismissed } = settings.prWatch
    const prWatch = {
      mode,
      events,
      ...(upgradeTipDismissed !== undefined ? { upgradeTipDismissed } : {})
    }
    // Pin the write to the host whose prWatch support was checked so a concurrent host switch never sends it to an older host.
    try {
      const reply = await call<{ settings: Partial<GlobalSettings> }>(
        environment,
        'settings.update',
        { prWatch }
      )
      publish(environment, reply.settings)
    } catch {
      // Keep local fallback when the paired host is unreachable.
    }
  }
  if (typeof settings.nativeChatAutoContinueAfterUsageLimit === 'boolean') {
    const status = await call<RuntimeStatus>(environment, 'status.get')
    if (status.capabilities?.includes(AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY)) {
      result.nativeChatAutoContinueAfterUsageLimit = settings.nativeChatAutoContinueAfterUsageLimit
    }
  }
  return result
}
