import { errorMessage } from '../../shared/errors/error-message'
import type { LegacyImportOptions } from '../native-chat/agent-session-journal/history-import/journal-legacy-import'
import type { JournalPayloadLimits } from '../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type { JournalReplacementItem } from '../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import { replacementItem } from '../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { createNewestItemWindow } from '../native-chat/agent-session-journal/history-import/journal-newest-item-window'
import { assertAdoptedSourceIdentity } from '../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import { createLegacyProviderTimelineIdentityScheme } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { readVibeStoredIdentity } from './vibe-stored-projection'
import { readVibeTranscript } from './vibe-transcript-reader'
import { vibeHistoryMessages } from './vibe-history-messages'

export async function prepareVibeImport(
  sessionId: string,
  options: LegacyImportOptions,
  limits: JournalPayloadLimits,
  retainedBytes: number
) {
  if (!options.filePath) {
    return { ok: false as const, error: 'The Vibe conversation store is unavailable.' }
  }
  try {
    const actual = await readVibeStoredIdentity(options.filePath, options.signal, true)
    if (actual.sessionId !== sessionId) {
      throw new Error('Vibe conversation identity does not match the requested session')
    }
    if (options.source) {
      await assertAdoptedSourceIdentity(
        options.source,
        actual,
        true,
        options.signal,
        'mistral-vibe'
      )
    }
    const messages = actual.entries
      ? vibeHistoryMessages(actual.entries)
      : await readVibeTranscript(options.filePath, sessionId, options.signal)
    const identity = createLegacyProviderTimelineIdentityScheme({
      agent: 'mistral-vibe',
      sessionId
    })
    const retained = createNewestItemWindow(retainedBytes)
    const turns = new Set<string>()
    for (const message of messages) {
      options.signal?.throwIfAborted()
      const key = identity.item({
        namespace: sessionId,
        key: { source: 'provider', value: message.id },
        family: 'item',
        thread: null
      })
      const item = replacementItem(message, key, limits)
      if (message.turnId) {
        const address = {
          namespace: sessionId,
          key: { source: 'provider' as const, value: message.turnId }
        }
        const turnKey = identity.turn(address)
        const turnItemId = agentJournalItemKey(turnKey)
        const turnScope = { kind: 'turn' as const, turnItemId }
        if (!turns.has(turnItemId)) {
          turns.add(turnItemId)
          const turn: JournalReplacementItem = {
            identity: turnKey,
            ownerFence: 0,
            observedAt: message.timestamp ?? undefined,
            turnScope,
            body: {
              kind: 'turn',
              turnId: identity.turnId(address),
              state: 'completed',
              ...(message.role === 'user' ? { userItemId: agentJournalItemKey(key) } : {})
            }
          }
          retained.push(turn)
        }
        item.turnScope = turnScope
      }
      retained.push(item)
    }
    const kept = retained.items()
    const keptTurns = new Set(
      kept
        .filter((item) => item.body.kind === 'turn')
        .map((item) => agentJournalItemKey(item.identity))
    )
    const items = kept.filter(
      (item) => item.turnScope?.kind !== 'turn' || keptTurns.has(item.turnScope.turnItemId)
    )
    if (messages.length && !items.length) {
      throw new Error('The latest Vibe turn exceeds the history import limit')
    }
    return { ok: true as const, items, sourceEmpty: messages.length === 0 }
  } catch (error) {
    return {
      ok: false as const,
      error: errorMessage(error),
      cause: error
    }
  }
}
