import type { RpcContext } from '../../../../core'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { isGeneratedId } from '../../../../../orchestration/db/generated-id'
import { getSessionArchiveDispatch } from '../../../../../orchestration/db/session-archive/session-archive-records'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  archiveOwnedBy,
  turnImportedBy
} from '../../../../../orchestration/workers/session-archive/session-archive-owner'
import {
  newestTurnNumber,
  openSessionArchiveRoot
} from '../../../../../orchestration/workers/session-archive/session-archive-store'
import type { ArchiveTurnRef } from '../../../../../orchestration/workers/session-archive/session-archive-transfer'

const NO_EFFECTS = { effectsApplied: false } as const
function refuse(message: string): never {
  throw new OrchestrationError(
    'permission_denied',
    `${message} No effects were applied.`,
    NO_EFFECTS
  )
}

/** The chat a move opens on its target: named by its move, so a resent restore finds it and the mover can move it on. */
export function movedChatSessionId(ref: ArchiveTurnRef): string {
  return `chatmv-${ref.taskId}-${ref.dispatchId}`
}

/** The paired Orca coordinating this call, by its link; null for this Orca itself. */
export function peerOwnerOf(ctx: Pick<RpcContext, 'orchestrationCaller'>): string | null {
  const caller = ctx.orchestrationCaller
  return caller?.kind === 'peer' ? caller.peerRun.conversation_id : null
}

/**
 * A seal over RPC comes only from a paired Orca's move. Its peer link carries this server's own
 * pairing (a runtime client with a verified device fingerprint), which already opens, reads and
 * closes any chat here, so the seal gives it nothing more; the ids it writes under are checked next.
 */
export function requirePeerMayMoveChat(owner: string | null): string {
  if (owner === null) {
    // This Orca's own moves seal in process.
    return refuse('A chat is sealed only by a move.')
  }
  return owner
}

/**
 * A seal writes under ids the caller picked: they must name a fresh chat move, never a worker's
 * Dispatch or another caller's move. A resent seal of the caller's own sealed move answers again.
 */
export async function requireFreshChatMove(
  db: OrchestrationDb,
  owner: string,
  ref: ArchiveTurnRef
): Promise<void> {
  if (!isGeneratedId(ref.dispatchId, 'chatmv') || !isGeneratedId(ref.taskId, 'task')) {
    refuse('A chat move seals only under chat move ids.')
  }
  const recorded = getSessionArchiveDispatch(db, ref.dispatchId)
  const root = await openSessionArchiveRoot(userData())
  if (!recorded && (await newestTurnNumber(root, ref.taskId, ref.dispatchId)) === null) {
    return
  }
  await requireOwnSealedChatMove(db, owner, ref)
}

/** A chat move this host sealed for `owner`: a resent seal, or the owner settling its outcome. */
export async function requireOwnSealedChatMove(
  db: OrchestrationDb,
  owner: string,
  ref: ArchiveTurnRef
): Promise<void> {
  if (!isGeneratedId(ref.dispatchId, 'chatmv') || !isGeneratedId(ref.taskId, 'task')) {
    refuse('A chat move seals only under chat move ids.')
  }
  const recorded = getSessionArchiveDispatch(db, ref.dispatchId)
  const root = await openSessionArchiveRoot(userData())
  const newest = await newestTurnNumber(root, ref.taskId, ref.dispatchId)
  const own =
    recorded?.state === 'sealed' &&
    recorded.task_id === ref.taskId &&
    newest !== null &&
    (await turnImportedBy(userData(), { ...ref, turn: newest }, owner))
  if (!own) {
    refuse('This chat move is not yours.')
  }
}

/** A paired Orca restores only an archive it brought here, or a turn its own seal wrote here. */
export async function requirePeerMayRestore(
  owner: string | null,
  ref: ArchiveTurnRef
): Promise<void> {
  if (owner === null) {
    return refuse('A chat is restored only by a move.')
  }
  const root = await openSessionArchiveRoot(userData())
  const newest = await newestTurnNumber(root, ref.taskId, ref.dispatchId)
  const allowed =
    (await archiveOwnedBy(userData(), ref, owner)) ||
    (newest !== null && (await turnImportedBy(userData(), { ...ref, turn: newest }, owner)))
  if (!allowed) {
    refuse('This archive is not yours to restore.')
  }
}

const MOVED_OPTION_KEYS = new Set(['model', 'effort'])

/** Only the chat's model and effort travel; permissions come from the target's own defaults. */
export function movedChatOptions(
  options: Record<string, string> | undefined | null
): Record<string, string> | undefined {
  const kept = Object.entries(options ?? {}).filter(([key]) => MOVED_OPTION_KEYS.has(key))
  return kept.length > 0 ? Object.fromEntries(kept) : undefined
}

function userData(): string {
  return getAppEnvironment().getPath('userData')
}
