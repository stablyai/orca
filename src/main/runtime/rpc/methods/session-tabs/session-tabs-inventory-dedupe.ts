import type { MobileSessionTabSubscription } from '../../../construction/runtime-identity-state'
import type { SessionTabsInventoryChange } from './session-tabs-inventory-coalescer'

export type PublishedWorktreeMeta = {
  contentRevision: number
  publicationEpoch: string
  senderRevisionKey: string | null | undefined
  agentSessionsUnverifiable: boolean
  clientHostedPagesUnreconciled: boolean
  initialSurfaceLaunchKey: string | null
  retiredTerminalSurfaces: SessionTabsInventoryChange['retiredTerminalSurfaces']
}

export type SessionTabsDedupeState =
  | SessionTabsInventoryChange
  | Omit<SessionTabsInventoryChange, 'snapshotVersion'>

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

/** Full-scope streams keep snapshotVersion so concurrent listAll + PTY A->B->A restores; agent-sessions scope strips it. */
export function projectionDedupeState(
  projected: SessionTabsInventoryChange,
  scope?: MobileSessionTabSubscription['scope']
): SessionTabsDedupeState {
  const state = withoutNavigationIntent(projected)
  return scope === 'agent-sessions' ? withoutSnapshotVersion(state) : state
}

function senderRevisionKey(snapshot: SessionTabsInventoryChange): string | null | undefined {
  if (snapshot.agentSenderAssociations === undefined) {
    return null
  }
  const revision = snapshot.agentSenderAssociations.revision
  return revision ? `${revision.epoch}\0${revision.revision}` : undefined
}

function initialSurfaceLaunchKey(snapshot: SessionTabsInventoryChange): string | null {
  const launch = snapshot.initialSurfaceLaunch
  return launch ? `${launch.launchId}\0${launch.agent}` : null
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
    clientHostedPagesUnreconciled: snapshot.clientHostedPagesUnreconciled === true,
    initialSurfaceLaunchKey: initialSurfaceLaunchKey(snapshot),
    retiredTerminalSurfaces: snapshot.retiredTerminalSurfaces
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
    published.clientHostedPagesUnreconciled === (snapshot.clientHostedPagesUnreconciled === true) &&
    published.initialSurfaceLaunchKey === initialSurfaceLaunchKey(snapshot) &&
    published.retiredTerminalSurfaces === snapshot.retiredTerminalSurfaces
  )
}

export function recordPublishedWorktreeMeta(
  byWorktree: Map<string, PublishedWorktreeMeta>,
  snapshot: SessionTabsInventoryChange,
  contentRevision: number | undefined
): void {
  if (contentRevision !== undefined) {
    byWorktree.set(snapshot.worktree, buildPublishedWorktreeMeta(snapshot, contentRevision))
  } else {
    byWorktree.delete(snapshot.worktree)
  }
}

export function canSkipChatScopeProjection(
  scope: MobileSessionTabSubscription['scope'],
  clientKind: 'mobile' | 'runtime' | undefined,
  delivery: 'reconciliation' | undefined,
  published: PublishedWorktreeMeta | undefined,
  snapshot: SessionTabsInventoryChange,
  contentRevision: number | undefined
): boolean {
  return (
    scope === 'agent-sessions' &&
    clientKind !== 'mobile' &&
    delivery !== 'reconciliation' &&
    snapshot.navigationIntent === undefined &&
    snapshot.removed !== true &&
    matchesPublishedChatScopeMeta(published, snapshot, contentRevision)
  )
}
