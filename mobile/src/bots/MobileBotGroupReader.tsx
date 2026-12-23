import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import {
  botGroupOperationAdmitted,
  createBotGroupJournalIndexer,
  type BotGroupLiveReader
} from '../../../src/shared/bots/bot-group'
import { botGroupTakesOverOf } from '../../../src/shared/bots/bot-group-turn-takeovers'
import type { StructuredMobileSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-contract'
import type { StructuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileStructuredAgentSession } from '../session/native-chat/agent-session/use-mobile-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileBotGroupReaderTurn } from './use-mobile-bot-group-transcript'

export type MobileBotGroupSession = StructuredMobileSession & {
  groupTurnItems: BotGroupLiveReader
}

export function useMobileBotGroupSessions() {
  const [sessions, setSessions] = useState<ReadonlyMap<string, MobileBotGroupSession>>(new Map())
  const report = useCallback(
    (id: string, session: MobileBotGroupSession | null) =>
      setSessions((previous) => {
        const next = new Map(previous)
        if (session) {
          next.set(id, session)
        } else {
          next.delete(id)
        }
        return next
      }),
    []
  )
  return { sessions, report }
}

export const MobileBotGroupReader = memo(function Reader({
  turn,
  client,
  pairedHostClient = client,
  sourceIdentity,
  support,
  report,
  onError,
  visible,
  connected
}: {
  turn: MobileBotGroupReaderTurn
  client: RpcClient
  pairedHostClient?: RpcClient
  sourceIdentity?: string
  support: StructuredAgentSessionHostSupport
  visible: boolean
  connected: boolean
  report: (id: string, session: MobileBotGroupSession | null) => void
  onError: (message: string) => void
}) {
  const session = useMobileStructuredAgentSession({
    client,
    pairedHostClient,
    sourceIdentity,
    sessionId: turn.sessionId,
    agent: turn.agent,
    enabled: visible,
    connected,
    hostSupport: support,
    onSendError: onError
  })
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const takesOver = useMemo(() => botGroupTakesOverOf(turn.personOperationIds), [turn])
  const groupTurnItems = useMemo(
    () => indexJournal(session.journal, turn.operationIds, undefined, takesOver),
    [indexJournal, session.journal.items, session.journal.submissions, turn.operationIds, takesOver]
  )
  const { hasMore, loadingEarlier, loadEarlier, status } = session.session
  useEffect(() => {
    if (
      visible &&
      connected &&
      status === 'ready' &&
      hasMore &&
      !loadingEarlier &&
      // Page only for a turn the session admitted; queued or refused ones have no older rows to find.
      turn.operationIds.some(
        (id) => botGroupOperationAdmitted(session.journal, id) && !groupTurnItems.hasTurnRows(id)
      )
    ) {
      void loadEarlier()
    }
  }, [
    visible,
    connected,
    status,
    hasMore,
    loadingEarlier,
    loadEarlier,
    turn.operationIds,
    groupTurnItems,
    session.journal
  ])
  const view = useMemo(() => ({ ...session, groupTurnItems }), [session, groupTurnItems])
  useEffect(() => {
    report(turn.sessionId, view)
  }, [turn.sessionId, view, report])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return null
})
