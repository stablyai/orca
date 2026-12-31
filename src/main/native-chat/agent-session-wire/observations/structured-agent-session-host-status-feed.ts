import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  LiveBackgroundWorkSignal,
  type BackgroundTaskAnswers
} from '#shared/agent-status/child-work/agent-background-work'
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
  type StructuredAgentSessionChildWorkProducer,
  type StructuredAgentSessionSubagentRowsDeps
} from './structured-agent-session-subagent-rows'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionConversationNaming } from '../host/structured-agent-session-host-types'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'

export type PublishChildWorkEvidence = (
  id: string,
  evidence: AgentChildWorkEvidence[],
  producer?: StructuredAgentSessionChildWorkProducer,
  answers?: BackgroundTaskAnswers
) => void

type AnswerState = {
  generation?: string | null
  pending?: ReadonlySet<string>
  saving: Set<ReadonlySet<string>>
  interruptedFor?: ReadonlySet<string>
}

const union = (a?: ReadonlySet<string>, b?: ReadonlySet<string>) =>
  a && b ? new Set([...a, ...b]) : (a ?? b)

/** Resolve deps lazily because field initializers run before host constructor assignments. */
export function createStructuredAgentSessionHostStatusFeed(args: {
  sessions: ReadonlyMap<string, StatusFeedSession & { journal: AgentSessionJournal }>
  starting?: (sessionId: string) => boolean
  compacting?: (sessionId: string) => boolean
  readUsageLimitContinue?: StructuredAgentSessionStatusFeedDeps['readUsageLimitContinue']
  switchHoldsEnd?: StructuredAgentSessionStatusFeedDeps['switchHoldsEnd']
  now: () => number
  currentWork: StructuredAgentSessionSubagentRowsDeps['currentWork']
  deps: () => {
    store: Pick<
      AgentSessionRecordStore,
      'getConversation' | 'replacedRuntime' | 'listConversations' | 'isSessionTabRetired'
    >
    resolveDefaultTargetSelection?: StructuredAgentSessionHostDeps['resolveDefaultTargetSelection']
    readTargetRecord?: AgentSessionRecordStore['getRecord']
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
}) {
  const answers = new WeakMap<StatusFeedSession, AnswerState>()
  const currentAnswers = (session: StatusFeedSession) => {
    const state = answers.get(session)
    if (state && state.generation !== session.child?.generation) {
      // Only unfinished replies depend on the old process. Writes have their own receipts.
      state.interruptedFor = union(state.interruptedFor, state.pending)
      state.pending = undefined
      state.generation = session.child?.generation
    }
    return state
  }
  const readAnswers = (id: string): BackgroundTaskAnswers | undefined => {
    const session = args.sessions.get(id)
    const state = session && currentAnswers(session)
    if (!state) {
      return
    }
    let owedTo = state.pending
    for (const saving of state.saving) {
      owedTo = union(owedTo, saving)
    }
    return { owedTo, interruptedFor: state.interruptedFor }
  }
  // Stage before publishing child endings, then include that publication in the journal barrier.
  const stageAnswers = (id: string, next: BackgroundTaskAnswers) => {
    const session = args.sessions.get(id)
    if (!session) {
      return
    }
    const state: AnswerState = currentAnswers(session) ?? {
      generation: session.child?.generation,
      saving: new Set()
    }
    answers.set(session, state)
    const saving = state.pending && !next.interruptedFor ? new Set(state.pending) : undefined
    if (saving) {
      next.owedTo?.forEach((root) => saving.delete(root))
      state.saving.add(saving)
    }
    state.pending = next.owedTo
    state.interruptedFor = union(state.interruptedFor, next.interruptedFor)
    const publish = async (
      producer: StructuredAgentSessionChildWorkProducer | undefined,
      wake: () => void
    ) => {
      let ok = true
      if (producer?.written) {
        try {
          ok = (await producer.written()).ok
        } catch {
          ok = false
        }
      }
      if (saving) {
        state.saving.delete(saving)
        if (!ok) {
          state.interruptedFor = union(state.interruptedFor, saving)
        }
      }
      if (args.sessions.get(id) !== session || currentAnswers(session) !== state) {
        return
      }
      if (!state.pending && !state.saving.size) {
        if (!state.interruptedFor) {
          answers.delete(session)
        }
        wake()
      }
      syncWork(id)
    }
    return (...params: Parameters<typeof publish>) =>
      void publish(...params).catch((error: unknown) => onWorkError(id, error))
  }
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
  const onWorkError = (sessionId: string, error: unknown) =>
    args.deps().logger.warn('background work listener failed', {
      scope: 'background-work-listener',
      sessionId,
      error
    })
  const backgroundWork = new LiveBackgroundWorkSignal(
    (sessionId) => feed.readChildWorkRecords(sessionId),
    (sessionId) => args.sessions.get(sessionId)?.journal.cursor(),
    onWorkError,
    readAnswers
  )
  const syncWork = (id: string) => {
    backgroundWork.sync(id)
    args.onChildWorkChanged?.(id)
  }
  const feed = new StructuredAgentSessionStatusFeed({
    nextTargetPreview: (sessionId) => {
      const deps = args.deps()
      const record = deps.readTargetRecord?.(sessionId)
      if (!record) {
        return undefined
      }
      if (record.stagedTargetSelection) {
        return { selection: record.stagedTargetSelection, source: 'staged' }
      }
      const selection = deps.resolveDefaultTargetSelection?.(record)
      return selection ? { selection, source: 'bot-default' } : null
    },
    sessions: args.sessions,
    starting: args.starting,
    compacting: args.compacting,
    readUsageLimitContinue: args.readUsageLimitContinue,
    switchHoldsEnd: args.switchHoldsEnd,
    runningPermissionMode: (sessionId) => args.deps().adapter?.runningPermissionMode?.(sessionId),
    onPublished: args.onPublished,
    getConversation: (sessionId) => args.deps().store.getConversation(sessionId),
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
      syncWork(sessionId)
    },
    drainChildWork: (sessionId) => subagentRows.drain(sessionId),
    // Forget removes the subject's children, which can withdraw a reader's exact command.
    onSubjectForgotten: syncWork
  })
  return Object.assign(feed, { backgroundWork, stageAnswers })
}
