import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatHarnessSwitch } from '../native-chat/session/options/structured/use-native-chat-harness-switch'
import { useStructuredAgentSessionHostExecution } from '../native-chat/session/status/structured-agent-session-status-hooks'
import { useStructuredAgentSession } from '../native-chat/session/structured/use-structured-agent-session'
import {
  createBotGroupJournalIndexer,
  type BotGroupLiveReader,
  type BotGroupTurn
} from '../../../../shared/bots/bot-group'
import { rowsBesideStreamedText } from '../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { structuredAgentTurnAnchors } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { useBotGroupSessionHistoryPaging } from './use-bot-group-session-history-paging'

export type BotGroupSession = ReturnType<typeof useStructuredAgentSession> & {
  sessionId: string
  /** The agent the session runs now, which a switch leaves apart from the bot's default. */
  agent: string
  harnessSwitch: ReturnType<typeof useNativeChatHarnessSwitch>
  groupTurnItems: BotGroupLiveReader
}

export function useBotGroupSessions(): {
  sessions: ReadonlyMap<string, BotGroupSession>
  report: (sessionId: string, session: BotGroupSession | null) => void
} {
  const [sessions, setSessions] = useState<ReadonlyMap<string, BotGroupSession>>(() => new Map())
  const mountedRef = useRef(true)
  const [pending] = useState(() => new Map<string, BotGroupSession | null>())
  const flushScheduledRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pending.clear()
    }
  }, [pending])
  const report = useCallback(
    (sessionId: string, session: BotGroupSession | null) => {
      pending.set(sessionId, session)
      if (flushScheduledRef.current) {
        return
      }
      flushScheduledRef.current = true
      // Coalesce reader fan-in outside passive effects and off DefaultLane so staggered SyncLane updates across many bots cannot trip React #185.
      queueMicrotask(() => {
        flushScheduledRef.current = false
        if (!mountedRef.current || pending.size === 0) {
          return
        }
        const batch = [...pending.entries()]
        pending.clear()
        startTransition(() =>
          setSessions((current) => {
            let next: Map<string, BotGroupSession> | null = null
            for (const [id, value] of batch) {
              if (value ? current.get(id) === value : !current.has(id)) {
                continue
              }
              if (next === null) {
                next = new Map(current)
              }
              if (value) {
                next.set(id, value)
              } else {
                next.delete(id)
              }
            }
            return next ?? current
          })
        )
      })
    },
    [pending]
  )
  return { sessions, report }
}

export const BotGroupSessionReader = memo(function BotGroupSessionReader({
  target,
  turn,
  visible,
  report
}: {
  /** The group's host, which runs its members' sessions. */
  target: RuntimeClientTarget
  turn: Pick<BotGroupTurn, 'sessionId' | 'agent'> & {
    operationIds: readonly string[]
    /** The room's person posts, whose steer into a turn a person's post opened takes its reply. */
    personOperationIds?: ReadonlySet<string>
  }
  visible: boolean
  report: (sessionId: string, session: BotGroupSession | null) => void
}): null {
  const hostExecution = useStructuredAgentSessionHostExecution(turn.sessionId, target)
  const agent = hostExecution.agent ?? turn.agent
  const controller = useStructuredAgentSession({
    sessionId: turn.sessionId,
    agent,
    hostStopping: hostExecution.stopping,
    hostOptionStamp: hostExecution.optionStamp,
    providerStarting: hostExecution.phase === 'starting',
    providerRunning: hostExecution.phase === 'ready',
    target,
    isVisible: visible,
    readRailOutline: false,
    queueFollowUps: true
  })
  const structure = rowsBesideStreamedText(controller.journalItems)
  const turnAnchors = useMemo(
    () => structuredAgentTurnAnchors(structure, controller.submissions),
    [structure, controller.submissions]
  )
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const persons = turn.personOperationIds
  const takesOver = useMemo(
    () => (persons ? (operationId: string) => persons.has(operationId) : undefined),
    [persons]
  )
  const journal = useMemo(
    () =>
      indexJournal(
        { items: controller.journalItems, submissions: controller.submissions },
        turn.operationIds,
        turnAnchors,
        takesOver
      ),
    [
      indexJournal,
      controller.journalItems,
      controller.submissions,
      turn.operationIds,
      turnAnchors,
      takesOver
    ]
  )
  useBotGroupSessionHistoryPaging({
    target,
    sessionId: turn.sessionId,
    operationIds: turn.operationIds,
    visible,
    epoch: controller.epoch,
    readCurrent: controller.readCurrent,
    hasOlder: controller.hasOlder,
    loadingOlder: controller.loadingOlder,
    olderHistoryGeneration: controller.olderHistoryGeneration,
    journal,
    oldestSequence: controller.journalItems[0]?.sequence ?? null,
    holdsQueuedMessage: controller.queuedMessages.holds,
    loadOlder: controller.loadOlder,
    retainHistory: controller.retainHistory,
    trimHistory: controller.trimHistory
  })
  const harnessSwitch = useNativeChatHarnessSwitch({
    sessionId: turn.sessionId,
    target,
    activeAgent: agent,
    fence: controller.fence,
    stagedTargetSelection: hostExecution.stagedTargetSelection,
    transportEnabled: true,
    needsStagedTarget: true,
    queuedCards: controller.queuedMessages.cards
  })
  const session = useMemo(
    () => ({
      ...controller,
      sessionId: turn.sessionId,
      agent,
      harnessSwitch,
      groupTurnItems: journal
    }),
    [controller, turn.sessionId, agent, harnessSwitch, journal]
  )
  useEffect(() => {
    report(turn.sessionId, session)
  }, [turn.sessionId, report, session])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return null
})
