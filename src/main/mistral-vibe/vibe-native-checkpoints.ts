import { createHash } from 'node:crypto'
import { vibeUserBounds } from './vibe-fork-mapping'
import { vibeHistoryPages, vibeSessionHistory } from './vibe-history-pages'
import { vibeString, type VibeObject } from './vibe-wire-values'
import {
  isProviderTimelineTurnInNamespace,
  providerTimelineTurnKeyPart
} from '../native-chat/agent-session-timeline/provider-timeline-identity'

type Request = (method: string, params: unknown) => Promise<unknown>

export async function vibeSessionTurns(request: Request, sessionId: string): Promise<VibeObject[]> {
  const turns: VibeObject[] = []
  for await (const page of vibeHistoryPages(request, sessionId, 'session/turns/list')) {
    turns.push(...page)
  }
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
  for await (const page of vibeHistoryPages(request, sessionId)) {
    const entry = page.find((entry) => entry.id === identity)
    if (entry) {
      return turns.findIndex((turn) => turn.id === entry.turnId)
    }
  }
  return -1
}

export function vibeHistoryDigest(history: VibeObject[]): string {
  const hash = createHash('sha256')
  for (const entry of history) {
    if (entry.type === 'message' || entry.type === 'reasoning' || entry.type === 'effect') {
      hash
        .update(
          JSON.stringify([
            entry.id,
            entry.type,
            entry.role,
            entry.content,
            entry.text,
            entry.detail,
            entry.state
          ])
        )
        .update('\n')
    }
  }
  return hash.digest('hex')
}

export async function prepareVibeRewind(request: Request, sessionId: string, beforeTurnId: string) {
  const turns = await vibeSessionTurns(request, sessionId)
  if (turns.some((turn) => turn.status === 'in_progress')) {
    return { ok: false as const, reason: 'busy' }
  }
  const history = await vibeSessionHistory(request, sessionId)
  const bounds = vibeUserBounds(history, sessionId, beforeTurnId)
  if (!bounds) {
    return { ok: false as const, reason: 'invalid-target' }
  }
  const index = turns.findIndex((turn) => turn.id === bounds.first.turnId)
  return {
    ok: true as const,
    entryId: vibeString(bounds.first.id),
    revert: {
      threadId: sessionId,
      beforeTurnId,
      keptTurnId: index > 0 ? vibeString(turns[index - 1]!.id) : null,
      historyDigest: vibeHistoryDigest(history),
      keptHistoryDigest: vibeHistoryDigest(history.slice(0, history.indexOf(bounds.first)))
    }
  }
}
