import type {
  CodexJournalTranslator,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import type { CodexJournalItems } from './codex-structured-journal-items'
import type { CodexRowAttribution } from '../background-work/codex-subagent-linkage'
import { settleCodexGoneCommands } from './codex-structured-journal-settlement'
import { publishCodexLifecycle } from './codex-structured-journal-sink'

/** A kept agent's running commands: seeded at a reattach, and settled once Codex confirms them gone. */
export function codexKeptCommandTranslation(
  deps: Pick<CodexJournalTranslatorDeps, 'sessionId' | 'sink' | 'now'>,
  items: Pick<CodexJournalItems, 'seedRunning' | 'streams' | 'activeItems'>,
  attributionFor: CodexRowAttribution
): Pick<CodexJournalTranslator, 'seedRunningItems' | 'seedRunningOutput' | 'settleGoneCommands'> {
  return {
    seedRunningItems: (threadId, turnId, running, identities) =>
      running.map((item, i) => items.seedRunning(threadId, turnId, item, identities?.[i])),
    seedRunningOutput: (threadId, itemId, output) =>
      items.streams.seedText(threadId, itemId, output),
    settleGoneCommands: (commands) => {
      const admission = settleCodexGoneCommands({
        sessionId: deps.sessionId ?? '',
        commands,
        at: deps.now?.() ?? Date.now(),
        sink: deps.sink,
        streams: items.streams,
        activeItems: items.activeItems,
        attributionFor
      })
      return admission.accepted ? publishCodexLifecycle(deps.sink) : admission
    }
  }
}
