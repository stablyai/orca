import { useCallback, useEffect, useMemo } from 'react'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionContextFloorSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { createAutomationResultClearanceLedger } from '../../../../../../shared/bots/bot-automation-result-marks'
import {
  clearNativeChatAutomationResultReplyTarget,
  useNativeChatReplyTarget
} from '../../composer/reply/native-chat-reply-target'

/** Clearance the composer owner keeps and acts on, apart from any result row.
 *  Notes are retained outside the live tail and the shown window, so a committed /clear is still
 *  detected after the source row unmounts or its window is replaced; a refused /clear advances no
 *  floor, so its staged quote stays. Runs after `observe` lands a new floor in the same commit. */
export function useStructuredAgentSessionAutomationClearance(args: {
  sessionId: string
  epoch: string | null
  composerScopeKey?: string
  liveItems: readonly AgentJournalRenderItem[]
  shownItems: readonly AgentJournalRenderItem[]
  contextFloor?: AgentJournalCursor
}): { automationResultCleared: (messageId: string) => boolean } {
  const { composerScopeKey, liveItems, shownItems } = args
  const ledger = useMemo(
    () => createAutomationResultClearanceLedger(`${args.sessionId}\0${args.epoch ?? ''}`),
    [args.sessionId, args.epoch]
  )
  const floor = agentSessionContextFloorSequence(args.contextFloor, args.epoch)
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- observe only folds journal rows into the retained ledger; it subscribes to nothing.
  useEffect(() => {
    ledger.observe(liveItems, floor)
    ledger.observe(shownItems, floor)
  }, [floor, ledger, liveItems, shownItems])
  const staged = useNativeChatReplyTarget(composerScopeKey ?? '')
  const automationResultCleared = useCallback(
    (messageId: string) => ledger.isCleared(messageId),
    [ledger]
  )
  useEffect(() => {
    if (composerScopeKey && staged?.automationResult && automationResultCleared(staged.messageId)) {
      clearNativeChatAutomationResultReplyTarget(composerScopeKey, staged.messageId)
    }
  }, [automationResultCleared, composerScopeKey, floor, liveItems, shownItems, staged])
  return { automationResultCleared }
}
