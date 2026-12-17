import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { indexPersistedPtySurfaceBindings } from '../../../runtime/terminal/identity/runtime-worktree-binding-index'
import { ptyIncarnationById } from './ownership-state'

export function savedPtyIncarnation(id: string, store?: Store): string | undefined {
  return (
    ptyIncarnationById.get(id) ??
    indexPersistedPtySurfaceBindings(store?.getWorkspaceSession?.()).get(id)?.incarnationId
  )
}

export async function resolveRestoredPtyIncarnation(
  provider: IPtyProvider,
  id: string,
  store?: Store,
  deadlineMs?: number
): Promise<string> {
  const expected = savedPtyIncarnation(id, store)
  let rows
  try {
    rows = await provider.listProcesses({ ptyIds: [id], includeUnrouted: true, deadlineMs })
  } catch {
    // A failed inventory, even "Session not found", is not proof of a successful shutdown.
    throw new TerminalSessionOwnerUnverifiedError(id)
  }
  const owners = rows.filter(
    (row) => row.id === id && (!expected || row.incarnationId === expected)
  )
  if (
    owners.length !== 1 ||
    !owners[0].incarnationId ||
    expected !== savedPtyIncarnation(id, store)
  ) {
    throw new TerminalSessionOwnerUnverifiedError(id)
  }
  return owners[0].incarnationId
}
