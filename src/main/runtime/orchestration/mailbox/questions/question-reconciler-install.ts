// Starts the agent-question reconciler when the orchestration database opens: it follows each
// installed chat host's status observations and every terminal agent's phase changes.
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  backgroundAnswerWaitMs,
  subagentAnswerWaitMs
} from '#shared/agent-status/child-work/agent-background-work'
import {
  chatBackgroundExitWake,
  SELF_WAKE_FALLBACK_MS
} from '../../workers/turn-stops/chat-worker-background-wake'
import { QuestionReconciler, type QuestionReconcilerDeps } from './question-reconciler'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { QuestionPartyReads } from './question-party-facts'
import {
  chatMayAnswerAfterPerson,
  chatTurnRunning,
  type ChatStateReader,
  type ObservedChatStateReader
} from '../../../../native-chat/agent-session-wire/observations/chat-turn-running'

export type QuestionReconcilerInstall = Omit<
  QuestionReconcilerDeps,
  'terminalParty' | 'reads' | 'readable' | 'notices'
> & {
  /** Settles once this start has brought back what takers run in, or gave up on it. */
  takersBack: Promise<unknown>
  isShuttingDown(): boolean
  reads: Omit<QuestionPartyReads, 'chatRunning'>
  /** As the reconciler's, with the chat status reader for the notice's wording. */
  notices(
    taker: string,
    messageIds: readonly string[],
    readChat: ChatStateReader
  ): ReturnType<QuestionReconcilerDeps['notices']>
  terminalOfPty(ptyId: string): string | null
  terminalOfPane(paneKey: string): string | null
  subscribePtys(listener: (ptyId: string | null) => void): () => void
  subscribePanes(listener: (change: AgentPaneChange) => void): () => void
}

export function installQuestionReconciler(
  db: OrchestrationDb,
  install: QuestionReconcilerInstall
): { reconciler: QuestionReconciler; stop: () => void } {
  const terminalParty = (handle: string | null) => (handle ? `terminal:${handle}` : null)
  let takersBack = false
  let readChat: ObservedChatStateReader | null = null
  /** Decides again for each chat held only by background work, once that ran too long to answer. */
  const workLimits = new Map<string, ReturnType<typeof setTimeout>>()
  /** Background work the chat's finished turn left running wakes it again, so it may still answer. */
  const awaitsOwnWork = (sessionId: string, turnEndedAt: number | undefined): boolean => {
    const reads = getStructuredAgentSessionHost()?.reads
    const work = reads?.readBackgroundWork(sessionId)
    const now = Date.now()
    const waitMs = Math.max(
      work ? backgroundAnswerWaitMs(work, now) : 0,
      // No event says such an agent was woken until its turn shows, so the wake gets a limit.
      chatBackgroundExitWake(reads?.sessionAgent(sessionId) ?? undefined) === 'fallback'
        ? subagentAnswerWaitMs(
            reads?.readChildWork(sessionId) ?? [],
            turnEndedAt,
            SELF_WAKE_FALLBACK_MS,
            now
          )
        : 0
    )
    clearTimeout(workLimits.get(sessionId))
    workLimits.delete(sessionId)
    if (waitMs > 0 && waitMs !== Infinity) {
      const limit = setTimeout(() => {
        workLimits.delete(sessionId)
        reconciler.chatObserved(sessionId, false)
      }, waitMs)
      workLimits.set(sessionId, limit.unref())
    }
    return waitMs > 0
  }
  const readChatNow: ChatStateReader = async (sessionId) => {
    const state = (await readChat?.(sessionId)) ?? null
    if (state !== 'overtaken') {
      return state
    }
    reconciler.chatReadOvertaken(sessionId)
    return null
  }
  const reconciler = new QuestionReconciler(db, {
    ...install,
    readable: () => takersBack && !install.isShuttingDown(),
    notices: (taker, messageIds) => install.notices(taker, messageIds, readChatNow),
    reads: {
      ...install.reads,
      // The chat's journal now, never its last event: a take can commit just before its turn shows.
      chatRunning: async (sessionId) => {
        const state = await readChatNow(sessionId)
        if (!state) {
          return null
        }
        if (chatMayAnswerAfterPerson(state)) {
          return 'awaits-person'
        }
        if (chatTurnRunning(state)) {
          return true
        }
        const last = state.latestRequest
        if (last?.turnState !== 'completed' || last.outcome !== 'success') {
          return null
        }
        return awaitsOwnWork(sessionId, last.settledAt)
      }
    },
    terminalParty: (ptyId) => terminalParty(install.terminalOfPty(ptyId))
  })
  const followChats = () => {
    readChat = null
    const host = getStructuredAgentSessionHost()
    const stopTurns = host?.subscribeTurnCompletions({
      id: 'agent-question-reconciler',
      emit: () => undefined,
      readsState: (read) => (readChat = read),
      onObserved: (sessionId, running) => reconciler.chatObserved(sessionId, running),
      onClosed: (sessionId) => reconciler.chatObserved(sessionId, false)
    })
    // Work can end, or its result be reacted to, without a new status of the chat.
    const stopWork = host?.reads.subscribeBackgroundWork((sessionId) =>
      reconciler.chatObserved(sessionId, false)
    )
    return () => {
      stopTurns?.()
      stopWork?.()
    }
  }
  let stopChats = followChats()
  const stopHost = onStructuredAgentSessionHostChanged(() => {
    stopChats()
    stopChats = followChats()
    // A new host reads the chats and sender records an earlier decision couldn't.
    reconciler.decideAll()
  })
  const stopPtys = install.subscribePtys((ptyId) => reconciler.ptyChanged(ptyId))
  const stopPanes = install.subscribePanes((change) => {
    const phase = change.kind === 'moved' ? change.to : change.phase
    if (reconciler.watching()) {
      const party = terminalParty(install.terminalOfPane(change.paneKey))
      reconciler.terminalChanged(party, phase === 'working')
      reconciler.paneChanged(change.paneKey, party)
    }
  })
  const stopEdges = reconciler.start(() => false)
  let stopped = false
  void install.takersBack.then(() => {
    // A quit during the start may already have closed the database.
    if (stopped || install.isShuttingDown()) {
      return
    }
    takersBack = true
    // A chat taker is decided once a chat host can read it; until then it would read as stopped.
    reconciler.decideAll(
      (taker) => !taker.startsWith('session:') || getStructuredAgentSessionHost() !== null
    )
  })
  return {
    reconciler,
    stop: () => {
      stopped = true
      stopEdges()
      stopPanes()
      stopPtys()
      stopHost()
      stopChats()
      workLimits.forEach((timer) => clearTimeout(timer))
    }
  }
}
