import type { CodexJournalGenericFrames } from './codex-structured-journal-generic-frames'
import type { CodexJournalItems } from './codex-structured-journal-items'
import type {
  CodexJournalTranslationAdmission,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import type { CodexJournalTurnBoundaries } from './codex-structured-journal-translation-turn-boundaries'
import '../items/codex-structured-item-translation'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import {
  readCodexNotificationThreadItem,
  readCodexSubagentActivity
} from '../background-work/codex-subagent-activity'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'
import { CodexReplyBoundaryWrites } from './codex-reply-boundary-write'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'

type ThreadItemEvent = Extract<CodexStructuredSessionEvent, { type: 'notification' }>

/** Null means no arm claimed the item; the caller falls back to a generic row. */
export type CodexThreadItemRouting = CodexJournalTranslationAdmission | null

export function createCodexThreadItemRouter(input: {
  deps: Pick<
    CodexJournalTranslatorDeps,
    'dispatchRequestOrigin' | 'onUserMessageEcho' | 'sink' | 'dispatchEchoes' | 'now'
  >
  items: Pick<CodexJournalItems, 'handle' | 'ordinals'>
  turnBoundaries: Pick<CodexJournalTurnBoundaries, 'attributeRequest'>
  genericFrames: Pick<CodexJournalGenericFrames, 'appendUnhandled'>
  replyBoundaries: CodexReplyBoundaryWrites
  activeTurn: (threadId: string) => string | null
}): (event: ThreadItemEvent) => CodexThreadItemRouting {
  return (event) => {
    const subagentItem = readCodexNotificationThreadItem(event.params, readCodexThreadItem)
    // The host records child activity; duplicating it here would create extra rows.
    if (subagentItem && readCodexSubagentActivity(subagentItem) !== null) {
      return CODEX_JOURNAL_ADMITTED
    }
    if (event.method === 'item/completed') {
      const item = readCodexNotificationThreadItem(event.params, readCodexThreadItem)
      if (item?.type === 'agentMessage') {
        input.replyBoundaries.noteCompletedAnswer(
          event.threadId,
          readCodexTurnId(event.params) ?? input.activeTurn(event.threadId),
          item
        )
      }
    }
    const translated = input.items.handle(event)
    if (translated.handled && translated.dispatchEcho) {
      const { clientMessageId, providerIdentity } = translated.dispatchEcho
      const requestOrigin = input.deps.dispatchRequestOrigin?.(clientMessageId) ?? null
      if (requestOrigin !== null && providerIdentity.provider === 'codex') {
        const attribution = input.turnBoundaries.attributeRequest({
          sessionId: event.sessionId,
          clientMessageId,
          threadId: providerIdentity.threadId,
          turnId: providerIdentity.turnId,
          requestOrigin
        })
        if (!attribution.accepted) {
          return attribution
        }
      }
      const boundary = input.replyBoundaries.onSteeredEcho({
        clientMessageId,
        providerIdentity,
        deps: input.deps
      })
      if (boundary && !boundary.accepted) {
        return boundary
      }
      input.deps.onUserMessageEcho?.(clientMessageId, providerIdentity)
    }
    return translated.handled
      ? translated.admission
      : input.genericFrames.appendUnhandled(
          `notification:${event.method}`,
          event.params,
          event.threadId
        )
  }
}

/** The reply-boundary writer and the item router wired together, as the translation owns them. */
export function createCodexThreadItemWiring(input: {
  deps: Pick<
    CodexJournalTranslatorDeps,
    'dispatchRequestOrigin' | 'onUserMessageEcho' | 'sink' | 'dispatchEchoes' | 'now'
  >
  items: Pick<CodexJournalItems, 'handle' | 'ordinals'>
  turnBoundaries: Pick<CodexJournalTurnBoundaries, 'attributeRequest'>
  genericFrames: Pick<CodexJournalGenericFrames, 'appendUnhandled'>
  attributionFor: CodexRowAttribution
  activeTurn: (threadId: string) => string | null
}): {
  replyBoundaries: CodexReplyBoundaryWrites
  routeThreadItem: (event: ThreadItemEvent) => CodexThreadItemRouting
} {
  const replyBoundaries = new CodexReplyBoundaryWrites()
  replyBoundaries.wireAttribution(input.attributionFor)
  const routeThreadItem = createCodexThreadItemRouter({
    deps: input.deps,
    items: input.items,
    turnBoundaries: input.turnBoundaries,
    genericFrames: input.genericFrames,
    replyBoundaries,
    activeTurn: input.activeTurn
  })
  return { replyBoundaries, routeThreadItem }
}
