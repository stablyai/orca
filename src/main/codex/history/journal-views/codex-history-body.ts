import { isDeepStrictEqual } from 'node:util'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexToolTurnKey } from '../../../native-chat/agent-session-journal/provider-history/journal-codex-tool-turn'
import * as cut from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'

export function codexHistoryBody(
  body: AgentJournalItemBody,
  saved: AgentJournalRenderItem | null,
  turnId: string | undefined,
  order: ReadonlyMap<string, number> | undefined,
  adopt: Map<string, string>
) {
  const previous = saved?.body
  const owner = previous?.kind === 'tool-call' && previous.codexHelperTurnId
  if (owner && turnId && owner !== turnId) {
    const rank = order?.get(owner) ?? (previous.output ? Infinity : -1)
    if (rank >= (order?.get(turnId) ?? 0)) {
      return previous
    }
  }
  let result = cut.withSavedCutOutput(body, saved)
  if (result.kind !== 'tool-call' || result.state === 'running' || !turnId) {
    return result
  }
  if (
    previous?.kind === 'tool-call' &&
    previous.state !== 'running' &&
    previous.output &&
    (previous.codexHelperPreview
      ? (previous.exitCode === result.exitCode && previous.state === result.state) ||
        (result.output && cut.matchesSavedPrefix(previous.output, result.output.head))
      : previous.codexHelperSnapshot || cut.isCapCut(previous.output)) &&
    previous.output.digest !== result.output?.digest &&
    cut.lessOutput(previous.output, result.output) &&
    previous.codexHelperTurnId === turnId
  ) {
    result = { ...result, output: previous.output }
    if (previous.codexHelperPreview) {
      result.codexHelperPreview = true
    }
  }
  if (saved && !owner && isDeepStrictEqual(previous, result)) {
    if (saved.itemId.includes('codex-item')) {
      adopt.set(codexToolTurnKey(saved), turnId)
    }
    return result
  }
  const tagged = { ...result, codexHelperTurnId: turnId }
  if (previous?.kind === 'tool-call' && previous.codexHelperSnapshot) {
    return isDeepStrictEqual(previous, { ...tagged, codexHelperSnapshot: true }) ? previous : tagged
  }
  return tagged
}
