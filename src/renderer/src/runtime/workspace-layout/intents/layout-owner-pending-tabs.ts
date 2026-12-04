// Defer select/focus/reveal/cleanup for layout-owner opens/closes until main’s answering frame arrives.

/** The tab main's frame shows (its own id for a repeat open), or null when main refused. */
type Outcome = string | null
/** `unconfirmed`: main may hold a tab a null outcome hides (its call failed, or the id is taken). */
type Waiter = (outcome: Outcome, unconfirmed: boolean) => void
/**
 * Why an open settled with no tab: 'absent', main refused it in a way that shows no tab holds its
 * ids; 'unconfirmed', main may hold one (its call failed, or it said the id is taken). Without a
 * reason (the window drew it as today, or main was not asked) the outcome says neither.
 */
export type NoTabReason = 'absent' | 'unconfirmed'

/** An open, with the group it asked for, or a close; `cleansFile`: a closeFile waits on it. */
type PendingAsk = { kind: 'open'; groupId?: string } | { kind: 'close'; cleansFile?: true }

type PendingTab = {
  worktreeId: string
  entityId: string
  ask: PendingAsk
  waiters: Waiter[]
}

const pending = new Map<string, PendingTab>()
const byEntity = new Map<string, Map<string, Set<string>>>()
let revision = 0
// What this window learned of main's opens, by tab id. 'absent': main refused the open in a way
// that shows no tab holds the id (`isLayoutOpenAbsenceRefusal`), or deleted its workspace. 'held':
// main may hold a tab under the id (an open it applied, a refusal saying the id is taken, a failed
// call, or an open a later one for the same id replaced before main answered), so no later
// refusal shows absence. An 'absent' entry goes once a cancel takes it or the id opens again. Past
// the cap the oldest go: a dropped 'absent' only makes a cancel answer "unconfirmed"; a dropped
// 'held' needs as many later opens between the open main may hold and a refused one for its id.
export const MAX_OPEN_FACTS = 512
const openFacts = new Map<string, 'absent' | 'held'>()

function noteOpenFact(tabId: string, fact: 'absent' | 'held'): void {
  if (fact === 'absent' && openFacts.get(tabId) === 'held') {
    return
  }
  openFacts.delete(tabId)
  openFacts.set(tabId, fact)
  if (openFacts.size > MAX_OPEN_FACTS) {
    const oldest = openFacts.keys().next().value
    if (oldest !== undefined) {
      openFacts.delete(oldest)
    }
  }
}

/** Whether main's answer showed no tab will appear under this id; true only once. */
export function takeRefusedTabOpen(tabId: string): boolean {
  if (openFacts.get(tabId) !== 'absent') {
    return false
  }
  openFacts.delete(tabId)
  return true
}

function forgetPendingTab(tabId: string, entry: PendingTab): void {
  pending.delete(tabId)
  revision++
  const workspaces = byEntity.get(entry.entityId)
  const tabs = workspaces?.get(entry.worktreeId)
  tabs?.delete(tabId)
  if (tabs?.size === 0) {
    workspaces?.delete(entry.worktreeId)
  }
  if (workspaces?.size === 0) {
    byEntity.delete(entry.entityId)
  }
}

/** Marks a tab as asked for; the returned settle runs its waiters once, with main's outcome. */
export function beginPendingTab(
  tabId: string,
  worktreeId: string,
  entityId: string,
  ask: PendingAsk
): (outcome: Outcome, reason?: NoTabReason) => void {
  const entry: PendingTab = { worktreeId, entityId, ask, waiters: [] }
  if (openFacts.get(tabId) === 'absent') {
    openFacts.delete(tabId)
  }
  const replaced = pending.get(tabId)
  if (replaced) {
    forgetPendingTab(tabId, replaced)
    // Main may yet apply the replaced open, and its answer no longer reaches this window.
    if (replaced.ask.kind === 'open') {
      noteOpenFact(tabId, 'held')
    }
  }
  pending.set(tabId, entry)
  revision++
  const workspaces = byEntity.get(entityId) ?? new Map<string, Set<string>>()
  const tabs = workspaces.get(worktreeId) ?? new Set<string>()
  tabs.add(tabId)
  workspaces.set(worktreeId, tabs)
  byEntity.set(entityId, workspaces)
  return (outcome, reason) => {
    if (pending.get(tabId) !== entry) {
      return
    }
    forgetPendingTab(tabId, entry)
    const unconfirmed = reason === 'unconfirmed'
    if (entry.ask.kind === 'open' && (outcome !== null || reason)) {
      noteOpenFact(tabId, outcome === null && reason === 'absent' ? 'absent' : 'held')
    }
    for (const run of entry.waiters) {
      try {
        run(outcome, unconfirmed)
      } catch (error) {
        console.warn('[layout-owner] pending tab waiter threw:', error)
      }
    }
  }
}

/** Runs `run` once main answered for this tab; at once with its own id when nothing is pending. */
export function afterPendingTab(tabId: string, run: Waiter): void {
  const entry = pending.get(tabId)
  if (entry) {
    entry.waiters.push(run)
  } else {
    run(tabId, false)
  }
}

export function isPendingTab(tabId: string): boolean {
  return pending.has(tabId)
}

/** The group a pending open asked for. */
export function pendingTabGroupId(tabId: string): string | undefined {
  const ask = pending.get(tabId)?.ask
  return ask?.kind === 'open' ? ask.groupId : undefined
}

/** Whether main has yet to answer this tab's open: it is not in the store until main does. */
export function isTabOpenPending(tabId: string): boolean {
  return pending.get(tabId)?.ask.kind === 'open'
}

/** Whether main has yet to answer this tab's close: a repeat close joins it, sending nothing. */
export function isTabClosePending(tabId: string): boolean {
  return pending.get(tabId)?.ask.kind === 'close'
}

/** Notes that a closeFile's cleanup waits on this tab's pending close. */
export function markPendingCloseCleansFile(tabId: string): void {
  const ask = pending.get(tabId)?.ask
  if (ask?.kind === 'close') {
    ask.cleansFile = true
  }
}

/** Whether a closeFile's cleanup already waits on this tab's pending close. */
export function pendingCloseCleansFile(tabId: string): boolean {
  const ask = pending.get(tabId)?.ask
  return ask?.kind === 'close' && ask.cleansFile === true
}

/** Whether a tab showing this entity is still being opened or closed. */
export function hasPendingEntityTab(worktreeId: string | null, entityId: string): boolean {
  const workspaces = byEntity.get(entityId)
  return worktreeId === null
    ? Boolean(workspaces?.size)
    : Boolean(workspaces?.get(worktreeId)?.size)
}

/** Whether this workspace is still opening a tab showing this entity. */
export function isEntityOpenPending(worktreeId: string, entityId: string): boolean {
  for (const tabId of byEntity.get(entityId)?.get(worktreeId) ?? []) {
    if (pending.get(tabId)?.ask.kind === 'open') {
      return true
    }
  }
  return false
}

/** Snapshot once for a batch that tests many content records. */
export function pendingEditorEntityIds(): ReadonlySet<string> {
  return new Set(byEntity.keys())
}

/** Runs `run` once every pending tab showing this entity is answered; at once when none is. */
export function afterPendingEntityTabs(
  worktreeId: string | null,
  entityId: string,
  run: () => void
): void {
  const workspaces = byEntity.get(entityId)
  const tabIds =
    worktreeId === null
      ? [...(workspaces?.values() ?? [])].flatMap((tabs) => [...tabs])
      : [...(workspaces?.get(worktreeId) ?? [])]
  afterPendingTabs(tabIds, () => run())
}

/** Runs `run` once each of these tabs is answered, with every outcome in order. */
export function afterPendingTabs(
  tabIds: readonly string[],
  run: (outcomes: Outcome[]) => void
): void {
  const outcomes: Outcome[] = []
  let left = tabIds.length
  if (left === 0) {
    run(outcomes)
    return
  }
  tabIds.forEach((tabId, index) =>
    afterPendingTab(tabId, (outcome) => {
      outcomes[index] = outcome
      left -= 1
      if (left === 0) {
        run(outcomes)
      }
    })
  )
}

export function _resetPendingTabsForTests(): void {
  pending.clear()
  openFacts.clear()
  revision++
  byEntity.clear()
}

/** Deletion retires outstanding placement requests before their late answers can recreate a view. */
export function retirePendingWorkspaceTabs(
  workspaceIds: ReadonlySet<string>,
  entityIds: ReadonlySet<string>
): void {
  for (const [id, entry] of pending) {
    if (workspaceIds.has(entry.worktreeId) || entityIds.has(entry.entityId)) {
      forgetPendingTab(id, entry)
      if (entry.ask.kind === 'open') {
        noteOpenFact(id, 'absent')
      }
      queueMicrotask(() => {
        for (const waiter of entry.waiters) {
          waiter(null, false)
        }
      })
    }
  }
}

export function pendingTabRevision(): number {
  return revision
}

export function pendingEntityWorkspaceIds(entityId: string): Iterable<string> {
  return byEntity.get(entityId)?.keys() ?? []
}
