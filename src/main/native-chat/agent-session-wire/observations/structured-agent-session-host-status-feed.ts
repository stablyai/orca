import { LiveBackgroundWorkSignal } from '../../../../shared/agent-status/child-work/agent-background-work'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import {
  deferredStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../host/structured-agent-session-logger'
import { StructuredAgentSessionStatusFeed } from './structured-agent-session-status-feed'

import type {
  StatusFeedSession,
  StructuredAgentSessionStatusFeedDeps
} from './structured-agent-session-status-feed-deps'
import type { StructuredAgentSessionStatusSink } from './structured-agent-session-status-ownership'
import {
  StructuredAgentSessionSubagentRows,
  type StructuredAgentSessionSubagentRowsDeps
} from './structured-agent-session-subagent-rows'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import type {
  StructuredAgentSessionConversationNaming,
  StructuredAgentSessionHostDeps
} from '../host/structured-agent-session-host-types'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'

type DefaultTargetDeps =
  | { resolveDefaultTargetSelection?: never }
  | (Pick<StructuredAgentSessionHostDeps, 'resolveDefaultTargetSelection'> & {
      store: Pick<AgentSessionRecordStore, 'getRecord'>
    })

/** Resolve deps lazily because field initializers run before host constructor assignments. */
export function createStructuredAgentSessionHostStatusFeed(args: {
  sessions: ReadonlyMap<string, StatusFeedSession & { journal: AgentSessionJournal }>
  starting?: (sessionId: string) => boolean
  readUsageLimitContinue?: StructuredAgentSessionStatusFeedDeps['readUsageLimitContinue']
  switchHoldsEnd?: StructuredAgentSessionStatusFeedDeps['switchHoldsEnd']
  now: () => number
  currentWork: StructuredAgentSessionSubagentRowsDeps['currentWork']
  deps: () => DefaultTargetDeps & {
    store: Pick<
      AgentSessionRecordStore,
      'getConversation' | 'replacedRuntime' | 'listConversations' | 'isSessionTabRetired'
    >
    logger: StructuredAgentSessionLogger
    adapter?: Pick<StructuredAgentSessionAdapter, 'runningPermissionMode'>
    onSessionStatusChanged?: StructuredAgentSessionStatusFeedDeps['onStatusChanged']
    statusSink?: StructuredAgentSessionStatusSink
    conversationNaming?: StructuredAgentSessionConversationNaming
    quietTurnEnd?: StructuredAgentSessionStatusFeedDeps['quietTurnEnd']
    isBotHome?: StructuredAgentSessionStatusFeedDeps['isBotHome']
  }
  onPublished?: StructuredAgentSessionStatusFeedDeps['onPublished']
  onAgentStarted?: (sessionId: string) => void
  onChildWorkChanged?: (sessionId: string) => void
}): StructuredAgentSessionStatusFeed & { backgroundWork: LiveBackgroundWorkSignal } {
  const subagentRows = new StructuredAgentSessionSubagentRows({
    journal: (sessionId) => args.sessions.get(sessionId)?.journal,
    fence: (sessionId) => structuredAgentSessionConversationFence(args.deps().store, sessionId),
    currentWork: args.currentWork,
    readChildWork: (sessionId) => {
      const records = new Map(
        feed.readChildWorkRecords(sessionId)?.map((record) => [record.childWorkId, record])
      )
      return feed.readChildWork(sessionId)?.map((view) => {
        const { residency, outcomeBasis } = records.get(view.id) ?? {}
        return {
          ...view,
          ...(residency ? { residency } : {}),
          ...(outcomeBasis ? { outcomeBasis } : {})
        }
      })
    },
    onWriteFailed: (sessionId, error) =>
      args.deps().logger.warn('writing a subagent row failed', {
        scope: 'subagent-rows',
        sessionId,
        error
      })
  })
  const backgroundWork = new LiveBackgroundWorkSignal(
    (sessionId) => feed.readChildWorkRecords(sessionId),
    (sessionId, error) =>
      args.deps().logger.warn('background work listener failed', {
        scope: 'background-work-listener',
        sessionId,
        error
      })
  )
  const feed = new StructuredAgentSessionStatusFeed({
    sessions: args.sessions,
    starting: args.starting,
    readUsageLimitContinue: args.readUsageLimitContinue,
    switchHoldsEnd: args.switchHoldsEnd,
    runningPermissionMode: (sessionId) => args.deps().adapter?.runningPermissionMode?.(sessionId),
    onPublished: args.onPublished,
    getConversation: (sessionId) => args.deps().store.getConversation(sessionId),
    groupDefaultTarget: (id) => {
      const deps = args.deps()
      if (!isBotGroupMemberSession(id) || !deps.resolveDefaultTargetSelection) {
        return undefined
      }
      const record = deps.store.getRecord(id)
      return record ? deps.resolveDefaultTargetSelection(record) : undefined
    },
    listConversations: () => args.deps().store.listConversations(),
    replacedRuntime: (sessionId) => args.deps().store.replacedRuntime(sessionId),
    quietTurnEnd: (sessionId, outcome, usageLimited) =>
      args.deps().quietTurnEnd?.(sessionId, outcome, usageLimited) === true,
    isBotHome: (workspaceId) => args.deps().isBotHome?.(workspaceId) === true,
    // A closed chat's agent can still run (a send, a worker); its row shows while it does.
    rowRetired: (sessionId) =>
      !args.sessions.get(sessionId)?.child && args.deps().store.isSessionTabRetired(sessionId),
    now: args.now,
    logger: deferredStructuredAgentSessionLogger(() => args.deps().logger),
    onStatusChanged: (summary, options) => args.deps().onSessionStatusChanged?.(summary, options),
    statusSink: () => args.deps().statusSink,
    namingActiveSessionIds: () => args.deps().conversationNaming?.activeSessionIds() ?? [],
    namingFailure: (sessionId) => args.deps().conversationNaming?.failure(sessionId),
    ...(args.onAgentStarted ? { onAgentStarted: args.onAgentStarted } : {}),
    onChildWorkChanged: (sessionId, producer) => {
      subagentRows.changed(sessionId, producer)
      backgroundWork.sync(sessionId)
      args.onChildWorkChanged?.(sessionId)
    },
    drainChildWork: (sessionId) => subagentRows.drain(sessionId),
    // Forget removes the subject's children, which can withdraw a reader's exact command.
    onSubjectForgotten: (sessionId) => {
      backgroundWork.sync(sessionId)
      args.onChildWorkChanged?.(sessionId)
    }
  })
  return Object.assign(feed, { backgroundWork })
}
