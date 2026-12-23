import { useCallback, useEffect, useMemo } from 'react'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionContextFloorSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import {
  automationResultEvidenceOf,
  createAutomationResultClearanceLedger
} from '../../../../../../shared/bots/bot-automation-result-marks'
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
 *  below from the ledger or the items themselves, re-checked as items change, so a note the
 *  capped ledger evicted before staging still records its evidence), so revocation survives this
 *  view unmounting and the journal epoch changing. Runs after `observe` lands a new floor in the
 *  same commit. */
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
  // The reply outlives this view, so its evidence is recorded on the reply itself. The capped
  // ledger may already have evicted the note (scroll-back re-observes it only to evict it again
  // as oldest), so the items themselves are searched too, and this re-runs as they change.
  useEffect(() => {
    if (!composerScopeKey || !staged?.automationResult) {
      return
    }
    const messageId = staged.messageId
    const inItems = (items: readonly AgentJournalRenderItem[]) => {
      const item = items.find((candidate) => candidate.itemId === messageId)
      return item ? automationResultEvidenceOf([item]).get(messageId) : undefined
    }
    const known = ledger.evidenceOf(messageId) ?? inItems(liveItems) ?? inItems(shownItems)
    if (known) {
      retainNativeChatAutomationResultEvidence(composerScopeKey, messageId, {
        sequence: known.sequence,
        read: known.read,
        epoch
      })
    }
  }, [composerScopeKey, epoch, ledger, liveItems, shownItems, staged])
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
      // The journal was rebuilt since staging: judge by the note as reloaded, if it is there.
      // Absent, an unread note is revoked only once the rebuilt journal has its own committed
      // /clear floor; an epoch bump alone (resume, paging) is not a clear, so it stays.
      const current = ledger.evidenceOf(target.messageId)
      return current ? !current.read && current.sequence < clearedFloor : clearedFloor > 0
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
