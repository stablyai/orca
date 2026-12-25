import { createStoredSetting } from '../storage/create-stored-setting'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListView
} from './agent-list-model'

function decodeAgentListView(raw: string | null): AgentListView {
  const parsed: unknown = raw ? JSON.parse(raw) : null
  if (!parsed || typeof parsed !== 'object') {
    return DEFAULT_AGENT_LIST_VIEW
  }
  const groupBy = 'groupBy' in parsed ? parsed.groupBy : undefined
  const showWorkers = 'showWorkers' in parsed ? parsed.showWorkers : undefined
  const unreadOnly = 'unreadOnly' in parsed ? parsed.unreadOnly : undefined
  return {
    groupBy:
      AGENT_LIST_GROUP_BY_CHOICES.find((choice) => choice === groupBy) ??
      DEFAULT_AGENT_LIST_VIEW.groupBy,
    showWorkers:
      typeof showWorkers === 'boolean' ? showWorkers : DEFAULT_AGENT_LIST_VIEW.showWorkers,
    unreadOnly: typeof unreadOnly === 'boolean' ? unreadOnly : DEFAULT_AGENT_LIST_VIEW.unreadOnly
  }
}

export const { load: loadAgentListView, save: saveAgentListView } =
  createStoredSetting<AgentListView>({
    key: 'orca:agentListView',
    decode: decodeAgentListView,
    encode: JSON.stringify
  })
