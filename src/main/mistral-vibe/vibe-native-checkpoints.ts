import { createHash } from 'node:crypto'
import { vibeUserBounds } from '../native-chat/agent-session-journal/forks/vibe-fork-mapping'
import {
  vibeHistoryPages,
  vibeSessionHistory
} from '../native-chat/transcript-history/mistral-vibe/vibe-history-pages'
import {
  isVibeObject,
  vibeString,
  type VibeObject
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { canonicalAgentSessionDigest } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'

type Request = (method: string, params: unknown) => Promise<unknown>

async function vibeSessionTurns(request: Request, sessionId: string): Promise<VibeObject[]> {
  const turns: VibeObject[] = []
  for await (const page of vibeHistoryPages(request, sessionId, 'session/turns/list')) {
    turns.push(...page)
  }
  return turns
}

function vibeHistoryDigest(history: readonly VibeObject[], marker?: VibeObject): string {
  // Keep old partial-history digests from authorizing recovery.
  const hash = createHash('sha256').update('orca-vibe-rewind-history-v2\0')
  for (const entry of history) {
    hash.update(canonicalAgentSessionDigest(entry))
  }
  if (marker) {
    hash.update(canonicalAgentSessionDigest(marker))
  }
  return hash.digest('hex')
}

function expectedMarker(sessionId: string, entryId: string): VibeObject {
  return {
    id: `checkpoint-rewind-${entryId}`,
    sessionId,
    turnId: null,
    inputEntryId: null,
    relatedEntryId: null,
    generationStatus: 'completed',
    type: 'checkpoint',
    kind: 'rewind',
    message: 'Conversation rewound',
    details: { entryId, inplace: true, restoreFiles: false }
  }
}

function isGoalNotice(entry: VibeObject): boolean {
  return entry.type === 'notice' && isVibeObject(entry.detail) && entry.detail.kind === 'goal'
}

function turnPublicStart(history: VibeObject[], anchor: number): number {
  const turn = history[anchor]!.turnId
  let start = anchor
  let sawNamedHook = false
  for (let index = anchor - 1; index >= 0; index--) {
    const entry = history[index]!
    // Vibe overlays goal notices on the harness history after cutting it.
    if (isGoalNotice(entry)) {
      continue
    }
    if (
      entry.type !== 'notice' ||
      !isVibeObject(entry.detail) ||
      entry.detail.scope !== 'pre_agent'
    ) {
      break
    }
    if (entry.turnId == null ? sawNamedHook : entry.turnId !== turn) {
      break
    }
    sawNamedHook ||= entry.turnId != null
    start = index
  }
  return start
}

function keptHistory(history: VibeObject[], boundary: VibeObject): VibeObject[] {
  const anchor = history.indexOf(boundary)
  const cut = turnPublicStart(history, anchor)
  const keptTurns = new Set<string>()
  const removedTurns = new Set<string>()
  for (const [index, entry] of history.entries()) {
    if (!isGoalNotice(entry) && typeof entry.turnId === 'string') {
      const turns = index < anchor ? keptTurns : removedTurns
      turns.add(entry.turnId)
    }
  }
  return history.filter((entry, index) => {
    if (!isGoalNotice(entry)) {
      return index < cut
    }
    // Vibe places goal notices by turn. Unowned notices survive only when they predate the cut.
    if (typeof entry.turnId === 'string') {
      if (removedTurns.has(entry.turnId)) {
        return false
      }
      if (keptTurns.has(entry.turnId)) {
        return true
      }
    }
    if (typeof entry.createdAt !== 'number' || typeof boundary.createdAt !== 'number') {
      throw new Error('Vibe did not timestamp a rewind boundary notice')
    }
    return entry.createdAt < boundary.createdAt
  })
}

export function compareVibeRewindHistory(history: VibeObject[], before: string, kept: string) {
  if (vibeHistoryDigest(history) === before) {
    return { ok: false, unchanged: true }
  }
  const last = history.at(-1)
  if (last?.type !== 'checkpoint' || last.kind !== 'rewind') {
    return { ok: false, unchanged: false }
  }
  const { createdAt, updatedAt, ...marker } = last
  // Only the newly appended marker's timestamp is unknown at prepare time.
  const ok =
    Number.isSafeInteger(createdAt) &&
    createdAt === updatedAt &&
    vibeHistoryDigest(history.slice(0, -1), marker) === kept
  return { ok, unchanged: false }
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
  const entryId = vibeString(bounds.first.id)
  return {
    ok: true as const,
    entryId,
    revert: {
      threadId: sessionId,
      beforeTurnId,
      keptTurnId: index > 0 ? vibeString(turns[index - 1]!.id) : null,
      historyDigest: vibeHistoryDigest(history),
      keptHistoryDigest: vibeHistoryDigest(
        keptHistory(history, bounds.first),
        expectedMarker(sessionId, entryId)
      )
    }
  }
}
