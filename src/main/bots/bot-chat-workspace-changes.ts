import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

/** Only bots with a saved placement for this host's workspace can have a different tree. */
export function watchLinkedBotWorkspaces(
  store: RuntimeStore | null,
  publish: (ids: string[]) => void
) {
  const watched = new Map<string, Set<string>>()
  const changed = (hostId: string, workspaceId: string) => {
    if (hostId !== 'local') {
      return
    }
    const ids = [...watched].flatMap(([bot, workspaces]) =>
      workspaces.has(workspaceId) ? [bot] : []
    )
    if (ids.length) {
      publish(ids)
    }
  }
  store?.onWorktreeMetaWritten?.(({ hostId, worktreeId, previous, next }) => {
    if (
      previous?.instanceId !== next.instanceId ||
      previous?.isArchived !== next.isArchived ||
      Boolean(previous?.botOwner && !previous.botOwner.released) !==
        Boolean(next.botOwner && !next.botOwner.released)
    ) {
      changed(hostId, worktreeId)
    }
  })
  store?.onStateWritten?.((_domains, options) => {
    const removed = options?.removedWorktreeMeta
    if (removed) {
      changed(removed.hostId, removed.worktreeId)
    }
  })
  return watched
}
