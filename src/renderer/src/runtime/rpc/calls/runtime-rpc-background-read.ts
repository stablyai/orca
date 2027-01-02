/**
 * Reads whose own params already say nobody asked for them: a background admission tier (git
 * status safety ticks, interval branch compares, unselected review reads) or a timer's
 * stale-while-revalidate read the user did not refresh (PR and checks polls). They are no use of an
 * idle WSL host and never wake one Orca stopped idle (#46567).
 */
export function isBackgroundRuntimeRead(params: unknown): boolean {
  if (typeof params !== 'object' || params === null) {
    return false
  }
  if ('admissionTier' in params && params.admissionTier === 'background') {
    return true
  }
  return (
    'reason' in params &&
    params.reason === 'swr' &&
    !('userRefresh' in params && params.userRefresh === true)
  )
}

/** A caller's tag can add background, never remove what the params already say. */
export function isBackgroundRuntimeCall(tagged: boolean | undefined, params: unknown): boolean {
  return tagged === true || isBackgroundRuntimeRead(params)
}

// A relayed WSL host's stream was just admitted: this window re-reads the host on its own (its
// workspaces, bots and settings), and a stream that ends and reopens on a timer would otherwise
// keep the host from ever idling. For this long after, a catch-up read of that host with no gesture
// on it is background; a person's own read, and any write, stays use. The window is a heuristic: long
// enough for the burst, short enough that a person's next read soon counts again. The host is awake
// (it admitted the stream), so a background read never needs to wake it.
export const RELAYED_CATCH_UP_READ_MS = 15_000
const catchUpUntil = new Map<string, number>()

// The reads a reopened stream's catch-up sends (QA's 18-request burst: workspaces, bots, settings),
// and the reads every bot view makes again when its host's stream comes back or a timer re-reads it.
// Named rather than inferred, so a write in the window, or a new read, is never mistaken for one.
const RELAYED_CATCH_UP_METHODS: ReadonlySet<string> = new Set([
  'automation.list',
  'automation.runs',
  'automation.show',
  'bots.activity',
  'bots.chatTree',
  'bots.chats',
  'bots.chats.own',
  'bots.composio.connections',
  'bots.composio.status',
  'bots.groups.list',
  'bots.items.owner.list',
  'bots.items.owner.show',
  'bots.tools.list',
  'bots.upNext.unseen',
  'pairedServerAsks.list',
  'bots.access.list',
  'bots.composio.key',
  'bots.list',
  'folderWorkspace.list',
  'orcaAccount.status',
  'pairedServerAsks.servers',
  'project.list',
  'projectGroup.list',
  'projectHostSetup.list',
  'repo.list',
  'settings.get',
  'settings.getAgentLaunch',
  'ssh.listRemovedTargetLabels',
  'ssh.listTargetSummaries',
  'status.get',
  'ui.get',
  'worktree.detectedList',
  'worktree.lineageList'
])

/** The window is about to read this relayed host again on its own, as its stream was admitted. */
export function noteRelayedHostCatchUp(environmentId: string, now = Date.now()): void {
  catchUpUntil.set(environmentId, now + RELAYED_CATCH_UP_READ_MS)
}

/** Whether this call to this host now is the window's own catch-up read rather than a person's. */
export function isRelayedHostCatchUpRead(
  environmentId: string,
  method: string,
  now = Date.now()
): boolean {
  if (!RELAYED_CATCH_UP_METHODS.has(method)) {
    return false
  }
  const until = catchUpUntil.get(environmentId)
  if (until === undefined) {
    return false
  }
  if (now >= until) {
    catchUpUntil.delete(environmentId)
    return false
  }
  return !hasRecentUserGestureFor(environmentId)
}

/** A click or key in the last few seconds while this host owns the focused workspace: typing in
 *  another workspace must not wake an idle-stopped WSL host some background call targets. */
export function hasRecentUserGestureFor(environmentId: string): boolean {
  if (typeof navigator === 'undefined' || navigator.userActivation?.isActive !== true) {
    return false
  }
  return readFocusedHostEnvironmentId() === environmentId
}

// Injected at startup by the store's owner: importing the store here would close an import cycle.
let readFocusedHostEnvironmentId: () => string | null = () => null

export function provideFocusedHostEnvironmentId(read: () => string | null): void {
  readFocusedHostEnvironmentId = read
}
