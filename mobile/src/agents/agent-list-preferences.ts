import * as z from 'zod'
import { salvagingArray } from '../../../src/shared/validation/zod-salvage'
import { createStoredSetting } from '../storage/create-stored-setting'
import {
  AGENT_LIST_GROUP_BY_CHOICES,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListView
} from './agent-list-model'

const storedProjects = salvagingArray(
  z.object({
    key: z.string(),
    name: z.string(),
    hostId: z.string().optional(),
    server: z.string().optional()
  })
)

function decodeAgentListView(raw: string | null): AgentListView {
  const parsed: unknown = raw ? JSON.parse(raw) : null
  if (!parsed || typeof parsed !== 'object') {
    return DEFAULT_AGENT_LIST_VIEW
  }
  const groupBy = 'groupBy' in parsed ? parsed.groupBy : undefined
  const showWorkers = 'showWorkers' in parsed ? parsed.showWorkers : undefined
  const unreadOnly = 'unreadOnly' in parsed ? parsed.unreadOnly : undefined
  const showClosed = 'showClosed' in parsed ? parsed.showClosed : undefined
  // Status was the default before None, so an unmarked one need not have been picked.
  const defaulted = groupBy === 'status' && !('statusPicked' in parsed)
  return {
    groupBy:
      AGENT_LIST_GROUP_BY_CHOICES.find((choice) => choice === groupBy && !defaulted) ??
      DEFAULT_AGENT_LIST_VIEW.groupBy,
    projects:
      storedProjects.safeParse('projects' in parsed ? parsed.projects : undefined).data ??
      DEFAULT_AGENT_LIST_VIEW.projects,
    showWorkers:
      typeof showWorkers === 'boolean' ? showWorkers : DEFAULT_AGENT_LIST_VIEW.showWorkers,
    unreadOnly: typeof unreadOnly === 'boolean' ? unreadOnly : DEFAULT_AGENT_LIST_VIEW.unreadOnly,
    showClosed: typeof showClosed === 'boolean' ? showClosed : DEFAULT_AGENT_LIST_VIEW.showClosed
  }
}

const encodeAgentListView = ({
  groupBy,
  projects,
  showWorkers,
  unreadOnly,
  showClosed
}: AgentListView) =>
  JSON.stringify({
    groupBy,
    showWorkers,
    unreadOnly,
    ...(showClosed ? { showClosed: true } : {}),
    ...(projects.length > 0 ? { projects } : {}),
    ...(groupBy === 'status' ? { statusPicked: true } : {})
  })

export const { load: loadAgentListView, save: saveAgentListView } =
  createStoredSetting<AgentListView>({
    key: 'orca:agentListView',
    decode: decodeAgentListView,
    encode: encodeAgentListView
  })
