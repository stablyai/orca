import { vibeObject, vibeObjects, vibeString, type VibeObject } from './vibe-wire-values'
import {
  isProviderTimelineTurnInNamespace,
  providerTimelineTurnKeyPart
} from '../native-chat/agent-session-timeline/provider-timeline-identity'

type Request = (method: string, params: unknown) => Promise<unknown>

export async function vibeSessionTurns(request: Request, sessionId: string): Promise<VibeObject[]> {
  const turns: VibeObject[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = vibeObject(
      await request('session/turns/list', {
        sessionId,
        page: { direction: 'forward', limit: 500, ...(cursor ? { cursor } : {}) }
      })
    )
    turns.push(...vibeObjects(page.items))
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
    if (cursor && cursors.has(cursor)) {
      throw new Error('Vibe repeated a history cursor')
    }
    if (cursor) {
      cursors.add(cursor)
    }
  } while (cursor)
  return turns
}

export function vibeTurnIndex(turns: VibeObject[], identity: string): number {
  return turns.findIndex((turn) => turn.id === identity || turn.inputEntryId === identity)
}

export async function resolveVibeTurnIndex(
  request: Request,
  sessionId: string,
  turns: VibeObject[],
  identity: string
): Promise<number> {
  if (isProviderTimelineTurnInNamespace(identity, sessionId)) {
    const part = providerTimelineTurnKeyPart(identity)
    if (part === null || part.includes('#')) {
      return -1
    }
    identity = decodeURIComponent(part)
  }
  const index = vibeTurnIndex(turns, identity)
  if (index >= 0) {
    return index
  }
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = vibeObject(
      await request('session/history/list', {
        sessionId,
        page: { direction: 'forward', limit: 500, ...(cursor ? { cursor } : {}) }
      })
    )
    const entry = vibeObjects(page.items).find((entry) => entry.id === identity)
    if (entry) {
      return turns.findIndex((turn) => turn.id === entry.turnId)
    }
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
    if (cursor && cursors.has(cursor)) {
      throw new Error('Vibe repeated a history cursor')
    }
    if (cursor) {
      cursors.add(cursor)
    }
  } while (cursor)
  return -1
}

export async function prepareVibeRewind(
  request: Request,
  sessionId: string,
  beforeTurnId: string
): Promise<VibeObject> {
  const turns = await vibeSessionTurns(request, sessionId)
  if (turns.some((turn) => turn.status === 'in_progress')) {
    return { ok: false, reason: 'busy' }
  }
  const index = await resolveVibeTurnIndex(request, sessionId, turns, beforeTurnId)
  if (index < 0 || !turns[index].inputEntryId) {
    return { ok: false, reason: 'invalid-target' }
  }
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = vibeObject(
      await request('session/history/list', {
        sessionId,
        page: { direction: 'forward', limit: 500, ...(cursor ? { cursor } : {}) }
      })
    )
    const opener = vibeObjects(page.items).find(
      (entry) =>
        entry.turnId === turns[index].id && entry.type === 'message' && entry.role === 'user'
    )
    if (opener) {
      return {
        ok: true,
        entryId: opener.id,
        revert: {
          threadId: sessionId,
          beforeTurnId,
          keptTurnId: index ? vibeString(turns[index - 1].id) : null
        }
      }
    }
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
    if (cursor && cursors.has(cursor)) {
      throw new Error('Vibe repeated a history cursor')
    }
    if (cursor) {
      cursors.add(cursor)
    }
  } while (cursor)
  return { ok: false, reason: 'invalid-target' }
}
