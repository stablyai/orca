import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation
} from '#shared/agent-launch/choices/agent-launch-settings'
import { ALL_TUI_AGENTS } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { applyAllAgentsPermission } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { hostAgentLaunchSettingsSource } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import * as chatSettings from './web-native-chat-settings'
import { zcodePlanSiteOwner } from './web-zcode-plan-site'

const NOT_READ = {
  defaultTuiAgent: null,
  disabledTuiAgents: [],
  agentCmdOverrides: {},
  agentLaunchChoices: {},
  agentDefaultArgs: {},
  agentDefaultEnv: {},
  agentPermissionDefault: 'own',
  agentPermissionOverrides: {},
  agentLaunchUnread: 'failed'
} satisfies Partial<GlobalSettings>
const EDITED_BY_MUTATION = [
  'agentCmdOverrides',
  'agentLaunchChoices',
  'agentDefaultArgs',
  'agentDefaultEnv'
] as const

type LaunchFields = Partial<Pick<GlobalSettings, keyof typeof NOT_READ>>

type Mutation = Exclude<AgentLaunchSettingsMutation, { type: 'seed-permission' }>

/** A host too old to tell leaves the browser's own values in place. */
const UNSUPPORTED: LaunchFields = { agentLaunchUnread: 'unsupported' }
let answer: { owner: string | null; fields: LaunchFields } | null = null
let lastRead = 0
let lastPublished = 0

function publish(
  environment: StoredWebRuntimeEnvironment,
  launch: AgentLaunchSettings | null,
  agentDefaultEnv: GlobalSettings['agentDefaultEnv']
): void {
  answer = {
    owner: zcodePlanSiteOwner(environment),
    fields: launch
      ? {
          ...hostAgentLaunchSettingsSource(launch),
          agentDefaultEnv,
          agentLaunchUnread: undefined
        }
      : UNSUPPORTED
  }
}

/** Never rejects: without an answer the last one stays, or the fields count as not read. */
export async function read(
  environment: StoredWebRuntimeEnvironment,
  hostSettings: Promise<{ settings: HostSettingsReply }>
): Promise<void> {
  const order = ++lastRead
  const launch = chatSettings.call(environment, 'settings.getAgentLaunch').then(
    (reply) => reply.settings,
    (error: { code?: unknown }) => {
      if (error.code === 'method_not_found') {
        return null
      }
      throw error
    }
  )
  try {
    const [agentLaunch, { settings }] = await Promise.all([launch, hostSettings])
    if (order > lastPublished) {
      lastPublished = order
      publish(environment, agentLaunch, settings.agentDefaultEnv)
    }
  } catch {}
}

function fieldsFor(environment: StoredWebRuntimeEnvironment): LaunchFields {
  return answer?.owner === zcodePlanSiteOwner(environment) ? answer.fields : NOT_READ
}

/** The agents run on the host, so its launch settings replace the browser's, which stay stored unread. */
export function project(
  settings: GlobalSettings,
  environment: StoredWebRuntimeEnvironment | null
): GlobalSettings {
  return environment ? { ...settings, ...fieldsFor(environment) } : settings
}

/** Saves the launch settings among `updates` on the host and returns the rest. */
export async function save(
  updates: Partial<GlobalSettings>,
  environment: StoredWebRuntimeEnvironment | null
): Promise<Partial<GlobalSettings>> {
  const { agentLaunchUnread: _unread, ...rest } = updates
  if (!environment) {
    return rest
  }
  const fields = fieldsFor(environment)
  if (fields === UNSUPPORTED) {
    return rest
  }
  const mutations = launchMutations(fields, updates)
  if (mutations.length > 0 && fields === NOT_READ) {
    throw new Error('agent_launch_settings_unavailable')
  }
  for (const mutation of mutations) {
    const reply = await chatSettings.call(environment, 'settings.mutateAgentLaunch', mutation)
    // A read already under way may still carry the old value.
    lastPublished = ++lastRead
    publish(environment, reply.settings, fields.agentDefaultEnv)
  }
  delete rest.defaultTuiAgent
  delete rest.disabledTuiAgents
  delete rest.agentPermissionDefault
  delete rest.agentPermissionOverrides
  return rest
}

function launchMutations(current: LaunchFields, updates: Partial<GlobalSettings>): Mutation[] {
  const mutations: Mutation[] = []
  if (EDITED_BY_MUTATION.some((key) => updates[key] !== undefined)) {
    throw new Error('Edit these with settings.mutateAgentLaunch')
  }
  const { defaultTuiAgent, disabledTuiAgents, agentPermissionDefault: choice } = updates
  if (defaultTuiAgent !== undefined && defaultTuiAgent !== current.defaultTuiAgent) {
    mutations.push({ type: 'default', agent: defaultTuiAgent })
  }
  for (const agent of disabledTuiAgents ? ALL_TUI_AGENTS : []) {
    const enabled = !disabledTuiAgents?.includes(agent)
    if (enabled === current.disabledTuiAgents?.includes(agent)) {
      mutations.push({ type: 'availability', agent, enabled })
    }
  }
  let saved = current.agentPermissionOverrides
  if (choice !== undefined && choice !== current.agentPermissionDefault) {
    mutations.push({ type: 'permission', choice })
    saved = applyAllAgentsPermission(current, choice).agentPermissionOverrides
  }
  const overrides = updates.agentPermissionOverrides
  for (const agent of overrides ? ALL_TUI_AGENTS : []) {
    if (overrides?.[agent] !== saved?.[agent]) {
      mutations.push({ type: 'permission', agent, choice: overrides?.[agent] ?? 'default' })
    }
  }
  return mutations
}
