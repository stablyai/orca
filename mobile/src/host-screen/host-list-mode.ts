import { DEFAULT_AGENT_LIST_VIEW, type AgentListView } from '../agents/agent-list-model'
import { createStoredSetting } from '../storage/create-stored-setting'
import { persistMirrored } from '../storage/mirrored-storage-keys'

export type HostListMode = 'sessions' | 'workspaces'

export const DEFAULT_HOST_LIST_MODE: HostListMode = 'sessions'

/** Computer screen defaults to project-grouped threads, matching the Threads tab. */
export const DEFAULT_HOST_AGENT_LIST_VIEW: AgentListView = {
  ...DEFAULT_AGENT_LIST_VIEW,
  groupBy: 'project'
}

export const { load: loadHostListMode, save: saveHostListMode } = createStoredSetting<HostListMode>(
  {
    key: 'orca:hostListMode',
    decode: (raw) => (raw === 'workspaces' ? 'workspaces' : 'sessions'),
    encode: (mode) => mode,
    write: persistMirrored
  }
)
