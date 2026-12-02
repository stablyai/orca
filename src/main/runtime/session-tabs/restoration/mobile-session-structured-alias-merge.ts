import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { isHeadlessBuiltPublication } from '../publication/mobile-session-snapshot-equality'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'

/** Only macOS volumes fold Unicode normalization; elsewhere NFD and NFC spellings are different
 *  directories, so an alias may differ by path syntax but never by its non-ASCII characters. */
function namesSameLocalDirectory(leftId: string, rightId: string): boolean {
  const nonAscii = (id: string): string => id.replace(/[^\u0080-\uffff]/g, '')
  return process.platform === 'darwin' || nonAscii(leftId) === nonAscii(rightId)
}

/** Pick the one local snapshot key matching `worktreeId` (exact first, then canonical identity) so
 *  local structured chat tabs stay unified with renderer terminal snapshots across Unicode/path aliases. */
export function resolveLocalStructuredSessionSnapshotKey(
  snapshots: Pick<MobileSessionSnapshotsByWorktree, 'has' | 'worktreeIdsForIdentity'>,
  tryGetHostId: (worktreeId: string) => WorkspaceSessionPartitionId | null,
  worktreeId: string
): string {
  if (snapshots.has(worktreeId)) {
    return worktreeId
  }
  const candidates = [...snapshots.worktreeIdsForIdentity(worktreeId)].filter((candidate) => {
    const hostId = tryGetHostId(candidate)
    return (
      (hostId === null || hostId === LOCAL_EXECUTION_HOST_ID) &&
      namesSameLocalDirectory(candidate, worktreeId)
    )
  })
  return candidates.length === 1 ? candidates[0]! : worktreeId
}

/** Fold startup-restored headless chat snapshots saved under an equivalent path spelling into the
 *  renderer's canonical snapshot when the renderer publishes that workspace, never touching other
 *  renderer-published spellings or other execution hosts. */
export function absorbHeadlessStructuredAliasSnapshots(args: {
  snapshots: MobileSessionSnapshotsByWorktree
  frameWorktree: string
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  incomingWorktreeIds: ReadonlySet<string> | null
  unchangedWorktreeIds: ReadonlySet<string> | null
  hasAcceptedRendererSnapshot: (worktreeId: string) => boolean
  tryGetHostId: (worktreeId: string) => WorkspaceSessionPartitionId | null
}): {
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  absorbedWorktreeIds: string[]
} {
  const { snapshots, frameWorktree, existing } = args
  const identities = snapshots.worktreeIdsForIdentity(frameWorktree)
  if (identities.size <= (existing ? 1 : 0)) {
    return { existing, absorbedWorktreeIds: [] }
  }
  const frameHostId = args.tryGetHostId(frameWorktree)
  if (frameHostId !== null && frameHostId !== LOCAL_EXECUTION_HOST_ID) {
    return { existing, absorbedWorktreeIds: [] }
  }
  let merged = existing
  const absorbedWorktreeIds: string[] = []
  for (const aliasId of identities) {
    if (
      aliasId === frameWorktree ||
      !namesSameLocalDirectory(aliasId, frameWorktree) ||
      args.incomingWorktreeIds?.has(aliasId) ||
      args.unchangedWorktreeIds?.has(aliasId) ||
      args.hasAcceptedRendererSnapshot(aliasId)
    ) {
      continue
    }
    const aliasSnapshot = snapshots.get(aliasId)
    if (
      !aliasSnapshot ||
      (!isHeadlessBuiltPublication(aliasSnapshot.publicationEpoch) &&
        !aliasSnapshot.publicationEpoch.startsWith('structured:'))
    ) {
      continue
    }
    const aliasHostId = args.tryGetHostId(aliasId)
    if (aliasHostId !== null && aliasHostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const aliasChatTabs = aliasSnapshot.tabs.filter(
      (tab): tab is RuntimeMobileSessionAgentTab => tab.type === 'agent-session'
    )
    if (aliasChatTabs.length === 0 || aliasChatTabs.length !== aliasSnapshot.tabs.length) {
      continue
    }
    absorbedWorktreeIds.push(aliasId)
    if (!merged) {
      merged = { ...aliasSnapshot, worktree: frameWorktree }
      continue
    }
    const existingIds = new Set(merged.tabs.map((tab) => tab.id))
    const existingSessionIds = new Set(
      merged.tabs.flatMap((tab) => (tab.type === 'agent-session' ? [tab.sessionId] : []))
    )
    const additions = aliasChatTabs.filter(
      (tab) => !existingIds.has(tab.id) && !existingSessionIds.has(tab.sessionId)
    )
    if (additions.length === 0) {
      continue
    }
    merged = {
      ...merged,
      snapshotVersion: Math.max(merged.snapshotVersion, aliasSnapshot.snapshotVersion),
      tabs: [...merged.tabs, ...additions]
    }
  }
  return { existing: merged, absorbedWorktreeIds }
}
