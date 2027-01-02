import { vibeHistoryPages } from '../native-chat/transcript-history/mistral-vibe/vibe-history-pages'
import {
  replayVibeUserUpdates,
  vibeEntryUpdates
} from '../native-chat/transcript-history/mistral-vibe/vibe-history-updates'
import {
  vibeObject,
  vibeString,
  type VibeRequest
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import type { VibeAppServerState } from './vibe-app-server-state'

export async function replayVibeHistory(
  owner: VibeAppServerState,
  request: VibeRequest,
  sessionId: string
) {
  const started = new Map<string, { promptId: string; index: number }>()
  const continuing = new Set<string>()
  for await (const entries of vibeHistoryPages(request, sessionId)) {
    for (const entry of entries) {
      // Forked history without native turns is already represented by the journal copy or first import.
      if (typeof entry.turnId !== 'string') {
        continue
      }
      if (
        entry.type === 'notice' &&
        vibeObject(entry.detail ?? {}).kind === 'goal' &&
        vibeObject(entry.detail).event === 'continued' &&
        !started.has(entry.turnId)
      ) {
        started.set(entry.turnId, { promptId: entry.turnId, index: started.size })
        owner.turnIdentities.set(entry.turnId, entry.turnId)
        continuing.add(entry.turnId)
        continue
      }
      const user = entry.type === 'message' && entry.role === 'user'
      let turn = started.get(entry.turnId)
      const first = !turn
      if (user && !turn) {
        turn = { promptId: vibeString(entry.id), index: started.size }
        started.set(entry.turnId, turn)
        owner.turnIdentities.set(entry.turnId, turn.promptId)
      }
      if (!turn) {
        continue
      }
      for (const update of user ? replayVibeUserUpdates(entry) : vibeEntryUpdates(entry)) {
        owner.notify('session/update', {
          sessionId,
          update: {
            ...update,
            _meta: {
              ...update._meta,
              ...(continuing.delete(entry.turnId) ? { vibeGoalContinuation: true } : {}),
              ...(user ? (first ? { promptIndex: turn.index } : { interjection: true }) : {})
            }
          },
          _meta: {
            isReplay: true,
            promptId: turn.promptId,
            eventId: entry.id,
            agentTimestampMs: entry.createdAt
          }
        })
      }
    }
  }
}
