import { migrateAgentPermissionChoice } from '../../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import {
  readWebRuntimeStatusSnapshots,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'
import { isSameRuntimeEnvironment, runtimeHostOwnedSettings } from './web-preference-normalization'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'

let agentEnv: { owner: string | null; value: GlobalSettings['agentDefaultEnv'] } | undefined

/** What a reply says its host owns, for localStorage; nothing once another host is paired. */
export function take(
  environment: StoredWebRuntimeEnvironment,
  settings: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  if (!isSameRuntimeEnvironment(requireActiveEnvironmentOrNull(), environment)) {
    return {}
  }
  const owned = runtimeHostOwnedSettings(settings)
  const { agentDefaultArgs, agentDefaultEnv } = settings
  if (!agentDefaultArgs || !agentDefaultEnv) {
    return owned
  }
  const status = readWebRuntimeStatusSnapshots().find(
    (snapshot) => snapshot.environmentId === environment.id
  )?.status
  // Hosts report the permission as flags inside the arguments and environment.
  const { agentDefaultEnv: value, ...launch } = migrateAgentPermissionChoice(
    { agentDefaultArgs, agentDefaultEnv },
    status?.hostPlatform ?? null
  )
  // Its values can be secrets, so they stay in memory.
  agentEnv = { owner: zcodePlanSiteOwner(environment), value }
  return { ...owned, ...launch }
}

export function project(settings: GlobalSettings): GlobalSettings {
  return agentEnv?.owner === zcodePlanSiteOwner(requireActiveEnvironmentOrNull())
    ? { ...settings, agentDefaultEnv: agentEnv.value }
    : settings
}
