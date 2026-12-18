import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { paneSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { getPtySshConnectionId, tryGetProviderForPty } from './registry'
import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { indexPersistedPtySurfaceBindings } from '../../../runtime/terminal/identity/runtime-worktree-binding-index'
import { ptyIncarnationById, ptyOwnership } from './ownership-state'

export function hasAttachedPtyIdentity(id: string): boolean {
  // Agent discovery records host and incarnation without attaching an exit stream.
  return (
    ptyOwnership.has(id) &&
    ptyIncarnationById.has(id) &&
    tryGetProviderForPty(id)?.hasPty?.(id) === true
  )
}

export function savedPtyBinding(id: string, store?: Store) {
  if (store && !hasAttachedPtyIdentity(id)) {
    const partition = paneSessionPartition(
      parsePtySessionId(id).worktreeId ?? '',
      getPtySshConnectionId(id)
    )
    return indexPersistedPtySurfaceBindings(store.getWorkspaceSession?.(partition)).get(id)
  }
  return undefined
}

export async function resolveRestoredPtyIncarnation(
  provider: IPtyProvider,
  id: string,
  store?: Store,
  deadlineMs?: number,
  routedOnly = false
): Promise<string> {
  const binding = savedPtyBinding(id, store)
  if (binding === null) {
    throw new TerminalSessionOwnerUnverifiedError(id)
  }
  const saved = binding?.incarnationId
  const route = provider.getPtyRoute?.(id)
  const expected = ptyIncarnationById.get(id) ?? saved ?? route?.incarnationId
  const targetOwnerOnly =
    routedOnly && !!route && route.incarnationId === expected && hasAttachedPtyIdentity(id)
  let rows
  try {
    rows = await provider.listProcesses({
      ptyIds: [id],
      includeUnrouted: !targetOwnerOnly,
      targetOwnerOnly,
      deadlineMs
    })
  } catch {
    // A failed inventory, even "Session not found", is not proof of a successful shutdown.
    throw new TerminalSessionOwnerUnverifiedError(id)
  }
  const candidates = rows.filter((row) => row.id === id)
  const owners = expected ? candidates.filter((row) => row.incarnationId === expected) : candidates
  if (
    owners.length !== 1 ||
    !owners[0].incarnationId ||
    (targetOwnerOnly && !hasAttachedPtyIdentity(id)) ||
    (routedOnly && owners[0].exiting) ||
    (saved && saved !== expected) ||
    (route && route.incarnationId !== expected) ||
    (routedOnly && (candidates.length !== 1 || owners[0].routed === false))
  ) {
    throw new TerminalSessionOwnerUnverifiedError(id)
  }
  return owners[0].incarnationId
}
