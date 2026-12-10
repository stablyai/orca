import {
  vibeObject,
  vibeObjects,
  vibeString,
  type VibeObject,
  type VibeRequest
} from './vibe-wire-values'
import { VibeStoredSessionError } from './vibe-stored-session-error'

export async function* vibeHistoryPages(
  request: VibeRequest,
  sessionId: string,
  method: 'session/history/list' | 'session/turns/list' = 'session/history/list'
) {
  const cursors = new Set<string>()
  let bytes = 0
  let cursor: string | undefined
  do {
    const page = vibeObject(
      await request(method, {
        sessionId,
        page: { direction: 'forward', limit: 500, ...(cursor ? { cursor } : {}) }
      })
    )
    const items = vibeObjects(page.items)
    bytes += Buffer.byteLength(JSON.stringify(items))
    if (bytes > 64 * 1024 * 1024 || cursors.size > 2000) {
      throw new VibeStoredSessionError('Vibe conversation exceeds the history read limit')
    }
    yield items
    cursor = page.nextCursor == null ? undefined : vibeString(page.nextCursor)
    if (cursor && cursors.has(cursor)) {
      throw new Error('Vibe repeated a history cursor')
    }
    if (cursor) {
      cursors.add(cursor)
    }
  } while (cursor)
}

export async function vibeSessionHistory(
  request: VibeRequest,
  sessionId: string
): Promise<VibeObject[]> {
  const history: VibeObject[] = []
  for await (const page of vibeHistoryPages(request, sessionId)) {
    history.push(...page)
  }
  return history
}
