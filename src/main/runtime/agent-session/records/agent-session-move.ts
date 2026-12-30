import { ChatMoveCut } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  ChatMoveIdentity,
  type ChatMoveAnswer
} from '#shared/rpc-contract/chat-move/chat-move-params'
import {
  isPersistedAgentSessionObservationRecord,
  isPersistedAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionRecord } from '#shared/agent-session/lifecycle/records/agent-session-record-stored-form'

export type ChatMoveCommand =
  | { action: 'decision' | 'cancel'; identity: ChatMoveIdentity }
  | { action: 'lock'; identity: ChatMoveIdentity; proof: string; label: string; cut?: ChatMoveCut }
  | { action: 'finish' | 'release'; identity: ChatMoveIdentity }
  | { action: 'point'; identity: ChatMoveIdentity; target: ChatMoveIdentity; label: string }

export type MoveResult = ChatMoveAnswer | 'locked' | 'moved' | 'released' | 'changed'

const SavedMove = lazyZodSchema(() =>
  ChatMoveIdentity.extend({
    label: z.string().min(1).max(512),
    state: z.enum(['locked', 'moved']),
    cut: ChatMoveCut.optional(),
    minimumNextFence: z.number().int().nonnegative().optional()
  })
)

export function readSavedMove(id: string, raw: unknown) {
  if (
    !isPersistedAgentSessionObservationRecord(raw) ||
    raw.sessionId !== id ||
    raw.lease.minimumNextFence !== 'moved' ||
    !('move' in raw)
  ) {
    return
  }
  const saved = SavedMove.safeParse(raw.move)
  if (!saved.success || saved.data.sessionId !== id) {
    return
  }
  const { move: _, ...original } = raw
  const restored = {
    ...original,
    lease: { ...raw.lease, minimumNextFence: saved.data.minimumNextFence }
  }
  if (isPersistedAgentSessionRecord(restored)) {
    return { move: saved.data, restored }
  }
  return undefined
}

export function movedRecord(id: string, raw: unknown) {
  const saved = readSavedMove(id, raw)
  return saved?.move.state === 'moved'
    ? decodePersistedAgentSessionRecord(saved.restored).record
    : undefined
}
