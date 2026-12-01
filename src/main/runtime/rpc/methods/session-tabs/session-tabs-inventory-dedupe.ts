import type { SessionTabsInventoryChange } from './session-tabs-inventory-coalescer'

export type PublishedWorktreeMeta = {
  contentRevision: number
  publicationEpoch: string
  senderRevisionKey: string | null | undefined
  agentSessionsUnverifiable: boolean
  worktreeInstanceId: string | undefined
}

export function withoutSnapshotVersion(
  snapshot: SessionTabsInventoryChange
): Omit<SessionTabsInventoryChange, 'snapshotVersion'> {
  const { snapshotVersion: _snapshotVersion, ...content } = snapshot
  return content
}

export function withoutNavigationIntent(
  snapshot: SessionTabsInventoryChange
): SessionTabsInventoryChange {
  if (snapshot.navigationIntent === undefined) {
    return snapshot
  }
  const copy: SessionTabsInventoryChange = { ...snapshot }
  delete copy.navigationIntent
  return copy
}

function senderRevisionKey(snapshot: SessionTabsInventoryChange): string | null | undefined {
  if (snapshot.agentSenderAssociations === undefined) {
    return null
  }
  const revision = snapshot.agentSenderAssociations.revision
  return revision ? `${revision.epoch}\0${revision.revision}` : undefined
}

export function buildPublishedWorktreeMeta(
  snapshot: SessionTabsInventoryChange,
  contentRevision: number
): PublishedWorktreeMeta {
  return {
    contentRevision,
    publicationEpoch: snapshot.publicationEpoch,
    senderRevisionKey: senderRevisionKey(snapshot),
    agentSessionsUnverifiable: snapshot.agentSessionsUnverifiable === true,
    worktreeInstanceId: snapshot.worktreeInstanceId
  }
}

/** O(1) gate for chat-scoped non-mobile streams: true when stored chat tabs and envelope metadata are unchanged. */
export function matchesPublishedChatScopeMeta(
  published: PublishedWorktreeMeta | undefined,
  snapshot: SessionTabsInventoryChange,
  contentRevision: number | undefined
): boolean {
  const senderKey = senderRevisionKey(snapshot)
  return (
    contentRevision !== undefined &&
    senderKey !== undefined &&
    published !== undefined &&
    published.contentRevision === contentRevision &&
    published.publicationEpoch === snapshot.publicationEpoch &&
    published.senderRevisionKey === senderKey &&
    published.agentSessionsUnverifiable === (snapshot.agentSessionsUnverifiable === true) &&
    published.worktreeInstanceId === snapshot.worktreeInstanceId
  )
}
