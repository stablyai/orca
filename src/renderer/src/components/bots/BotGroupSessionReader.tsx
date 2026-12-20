import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHostExecution } from '../native-chat/session/status/structured-agent-session-status-hooks'
import { useNativeChatHarnessSwitch } from '../native-chat/session/options/structured/use-native-chat-harness-switch'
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
  agent: string
  groupTurnItems: BotGroupLiveReader
  harnessSwitch: ReturnType<typeof useNativeChatHarnessSwitch>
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
  const execution = useStructuredAgentSessionHostExecution(turn.sessionId, target)
  const agent = execution.agent ?? turn.agent
  const controller = useStructuredAgentSession({
    sessionId: turn.sessionId,
    agent,
    hostOptionStamp: execution.optionStamp,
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
  const control = useNativeChatHarnessSwitch({
    sessionId: turn.sessionId,
    target,
    activeAgent: agent,
    fence: controller.fence,
    stagedTargetSelection: execution.stagedTargetSelection,
    transportEnabled: controller.readCurrent
  })
  const harnessSwitch = execution.stagedTargetSelection ? control : null
  const session = useMemo(
    () => ({ ...controller, agent, groupTurnItems: journal, harnessSwitch }),
    [controller, agent, journal, harnessSwitch]
  )
  useEffect(() => {
    report(turn.sessionId, session)
  }, [turn.sessionId, report, session])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return null
})
