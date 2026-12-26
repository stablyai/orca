import type { PreloadApi } from '../../../../../preload/api-types'
import { hostAgentLaunchSettingsSource } from '@/runtime/agent-launch-settings/host-agent-launch-settings-source'
import { normalizeDefaultTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsSource
} from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import { resolveAgentPermission } from '../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  liftAgentPermissionEnv,
  migrateAgentPermissionChoice
} from '../../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { callWebRuntimeEnvironment } from '../../runtime/client/web-runtime-calls'
import {
  readWebRuntimeStatusSnapshots,
  requireActiveEnvironmentOrNull,
  resolveEnvironment
} from '../../runtime/client/web-runtime-session'
import { HOST_AGENT_SETTINGS_STORAGE_KEY, readJson, writeJson } from '../web-storage'
import * as chatSettings from './web-native-chat-settings'
import { isSameRuntimeEnvironment } from './web-preference-normalization'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'

type LaunchReply = { settings: AgentLaunchSettings }
/** `launch` is null from a host too old to report it, and absent when the read failed. */
type LaunchRead = { order: number; launch?: AgentLaunchSettings | null }

let snapshot: { owner: string | null; settings: AgentLaunchSettingsSource } | undefined
let lastOrder = 0
let snapshotOrder = 0

function readSnapshot() {
  snapshot ??= readJson(HOST_AGENT_SETTINGS_STORAGE_KEY, { owner: null, settings: {} })
  return snapshot
}

function hostPlatform(environment: StoredWebRuntimeEnvironment): NodeJS.Platform | null {
  const status = readWebRuntimeStatusSnapshots().find(
    ({ environmentId }) => environmentId === environment.id
  )?.status
  return status?.hostPlatform ?? null
}

/** Drops a reply that a newer one overtook, or that a host paired before sent. */
function keep(
  environment: StoredWebRuntimeEnvironment,
  order: number,
  settings: AgentLaunchSettingsSource
): void {
  if (
    order < snapshotOrder ||
    !isSameRuntimeEnvironment(requireActiveEnvironmentOrNull(), environment)
  ) {
    return
  }
  snapshotOrder = order
  const owner = zcodePlanSiteOwner(environment)
  snapshot = { owner, settings }
  // Environment values can be secrets, so they stay in memory.
  const { agentDefaultEnv: _secrets, ...stored } = settings
  try {
    writeJson(HOST_AGENT_SETTINGS_STORAGE_KEY, { owner, settings: stored })
  } catch {
    // This copy only serves an offline start, so full browser storage must not fail the read or save.
  }
}

/** The host's permission as stored; settings.get only reports it as flags. Never rejects. */
export async function read(environment: StoredWebRuntimeEnvironment): Promise<LaunchRead> {
  const order = ++lastOrder
  try {
    const reply = await chatSettings.call<LaunchReply>(environment, 'settings.getAgentLaunch')
    return { order, launch: reply.settings }
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found') ? { order, launch: null } : { order }
  }
}

export function publish(
  environment: StoredWebRuntimeEnvironment,
  settings: Partial<GlobalSettings>,
  { order, launch }: LaunchRead
): void {
  const { agentDefaultArgs, agentDefaultEnv } = settings
  if (launch === undefined || !agentDefaultArgs || !agentDefaultEnv) {
    return
  }
  const platform = hostPlatform(environment)
  if (!launch?.agentPermission) {
    // This host stores the permission as flags in the arguments and environment.
    keep(environment, order, {
      defaultTuiAgent: normalizeDefaultTuiAgent(settings.defaultTuiAgent),
      disabledTuiAgents: settings.disabledTuiAgents ?? [],
      agentCmdOverrides: settings.agentCmdOverrides ?? {},
      ...migrateAgentPermissionChoice({ agentDefaultArgs, agentDefaultEnv }, platform)
    })
    return
  }
  const source = hostAgentLaunchSettingsSource(launch)
  keep(environment, order, {
    ...source,
    // settings.get adds Full access to the environment; the typed permission adds it again.
    agentDefaultEnv: Object.fromEntries(
      Object.entries(agentDefaultEnv).map(([agent, env]) => [
        agent,
        isTuiAgent(agent) && resolveAgentPermission(agent, source).choice === 'full-access'
          ? liftAgentPermissionEnv(agent, env, platform).env
          : env
      ])
    )
  })
}

export async function refresh(
  environment: StoredWebRuntimeEnvironment,
  settings: Partial<GlobalSettings>
): Promise<void> {
  publish(environment, settings, await read(environment))
}

/** A saved change's reply is newer than every read that began before it. */
export async function mutate(
  request: Parameters<PreloadApi['runtimeEnvironments']['call']>[0]
): Promise<RuntimeRpcResponse<LaunchReply>> {
  const environment = resolveEnvironment(request.selector)
  const response = await callWebRuntimeEnvironment<LaunchReply>(request)
  if (response.ok && response.result.settings.agentPermission) {
    const { agentDefaultEnv: _none, ...source } = hostAgentLaunchSettingsSource(
      response.result.settings
    )
    const { owner, settings } = readSnapshot()
    keep(environment, ++lastOrder, {
      ...(owner === zcodePlanSiteOwner(environment) ? settings : {}),
      ...source
    })
  }
  return response
}

export function project(settings: GlobalSettings): GlobalSettings {
  const { owner, settings: owned } = readSnapshot()
  return owner !== null && owner === zcodePlanSiteOwner(requireActiveEnvironmentOrNull())
    ? { ...settings, ...owned }
    : settings
}
