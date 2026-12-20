import { useCallback, useEffect, useMemo } from 'react'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionContextFloorSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { createAutomationResultClearanceLedger } from '../../../../../../shared/bots/bot-automation-result-marks'
import {
  clearNativeChatAutomationResultReplyTarget,
  retainNativeChatAutomationResultEvidence,
  useNativeChatReplyTarget,
  type NativeChatAutomationResultEvidence
} from '../../composer/reply/native-chat-reply-target'

/** The slice of a staged reply clearance decides on: its message, and the evidence it carries. */
export type NativeChatAutomationReplyTarget = {
  messageId: string
  automationEvidence?: NativeChatAutomationResultEvidence
}

/** Clearance the composer owner keeps and acts on, apart from any result row.
 *  Notes are retained outside the live tail and the shown window, so a committed /clear is still
 *  detected after the source row unmounts or its window is replaced; a refused /clear advances no
 *  floor, so its staged quote stays. The staged reply also carries its own evidence (filled in
 *  below from the ledger at staging), so revocation survives this view unmounting and the journal
 *  epoch changing. Runs after `observe` lands a new floor in the same commit. */
export function useStructuredAgentSessionAutomationClearance(args: {
  sessionId: string
  epoch: string | null
  composerScopeKey?: string
  liveItems: readonly AgentJournalRenderItem[]
  shownItems: readonly AgentJournalRenderItem[]
  contextFloor?: AgentJournalCursor
}): { automationResultCleared: (target: NativeChatAutomationReplyTarget) => boolean } {
  const { composerScopeKey, epoch, liveItems, shownItems } = args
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
  // The reply outlives this view, so its evidence is recorded on the reply itself.
  useEffect(() => {
    if (!composerScopeKey || !staged?.automationResult) {
      return
    }
    const known = ledger.evidenceOf(staged.messageId)
    if (known) {
      retainNativeChatAutomationResultEvidence(composerScopeKey, staged.messageId, {
        sequence: known.sequence,
        read: known.read,
        epoch
      })
    }
  }, [composerScopeKey, epoch, ledger, staged])
  const automationResultCleared = useCallback(
    (target: NativeChatAutomationReplyTarget): boolean => {
      if (ledger.isCleared(target.messageId)) {
        return true
      }
      const evidence = target.automationEvidence
      if (!evidence || evidence.read) {
        return false
      }
      const clearedFloor = Math.max(floor, ledger.floorSequence())
      if (evidence.epoch === epoch) {
        return evidence.sequence < clearedFloor
      }
      // The journal was rebuilt since staging: judge by the note as reloaded, if it is there;
      // an unread note absent from the rebuilt journal is out of the new context.
      const current = ledger.evidenceOf(target.messageId)
      return current ? !current.read && current.sequence < clearedFloor : true
    },
    [epoch, floor, ledger]
  )
  useEffect(() => {
    if (composerScopeKey && staged?.automationResult && automationResultCleared(staged)) {
      clearNativeChatAutomationResultReplyTarget(composerScopeKey, staged.messageId)
    }
  }, [automationResultCleared, composerScopeKey, floor, liveItems, shownItems, staged])
  return { automationResultCleared }
}
