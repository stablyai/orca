import type { ProviderChild } from '../../provider-process/provider-child'
import {
  terminateDescendantSnapshotWithVerdict,
  type DescendantTreeVerdict
} from '../../pty/process-retirement/pty-descendant-exit-verification'
import {
  captureDescendantSnapshot,
  type DescendantSnapshot
} from '../../pty/process-retirement/pty-descendant-termination'
import { terminateWindowsProcessTree } from '../../pty/process-retirement/windows-process-tree-kill'
import {
  snapshotWindowsProcessTree,
  terminateWindowsProcessTreeMembers,
  verifyWindowsProcessTreeGone,
  type WindowsProcessTreeSnapshot
} from '../../windows/windows-process-tree-identity'
import { mergeClaudeDescendantSnapshots } from './claude-child-tree-snapshot'
import { terminateClaudeRoot } from './claude-child-root-termination'
import { killProviderWriter } from '../../provider-process/provider-process-teardown'
import { waitForProcessExitUntil } from '../../provider-process/provider-process-exit-deadline'
import {
  FORCED_EXIT_MS,
  proveClaudeChildExitWithReaper,
  type ClaudeChildExitProofInput
} from './claude-child-exit-proof-ladder'

// Preserve observed exits and live descendants across later unreadable tables.
const TREE_VERDICT_TRUST: Record<DescendantTreeVerdict, number> = {
  unverifiable: 0,
  live: 1,
  exited: 2
}

type ReapableChild = Pick<ProviderChild, 'pid' | 'kill' | 'leaderExited'>

// A missing or exited root may have reparented descendants; its walk cannot prove an empty tree.
function admissibleTree(
  captured: DescendantSnapshot | null,
  exited: boolean
): DescendantSnapshot | null {
  if (!captured || exited) {
    return null
  }
  return captured.rootPgid === null || !captured.root ? null : captured
}

export type ClaudeChildTreeReaperDeps = {
  site: string
  platform?: NodeJS.Platform
  supervised?: boolean
  /** Whether the root's exit has been observed; only a live root can be walked. */
  exited?: () => boolean
  captureDescendants?: (rootPid: number) => Promise<DescendantSnapshot | null>
  terminateDescendants?: (snapshot: DescendantSnapshot) => Promise<DescendantTreeVerdict>
  /** `taskkill /T /F` on the held root; true only when taskkill reports the tree terminated. */
  terminateWindowsTree?: (rootPid: number) => Promise<boolean>
  /** The root's exit. Given, the Windows tree is snapshotted before the first forced taskkill, so
   *  its exit stays provable after a failed taskkill or the root's exit. */
  windowsRootExit?: Promise<void>
}

export type ClaudeChildTreeReaper = {
  /** Capture before root exit reparents descendants; failed reads remain retryable while it lives. */
  capture(): Promise<void>
  /** Refresh a live root's snapshot at the close boundary; a failed refresh keeps the prior proof. */
  refresh?: () => Promise<void>
  /** Concurrent calls share one reap; later calls reverify the retained snapshot. */
  reap(): Promise<DescendantTreeVerdict>
  /** Latched evidence: POSIX observations, Windows taskkill reports or snapshot checks; unreadable tables cannot erase it. */
  readonly treeVerdict: DescendantTreeVerdict
  /** Once a reap reaches the live root, its later exit cannot count as voluntary. */
  readonly forcedReapAttempted: boolean
  readonly killDelivered?: boolean
  /** The root exited before any snapshot of its tree was taken, so no reap can ever observe it. */
  readonly treeUnobservable?: boolean
}

// Pipe children have no PTY job to sweep; only explicit tree verification can prove their exit.
export function createClaudeChildTreeReaper(
  child: ReapableChild,
  deps: ClaudeChildTreeReaperDeps
): ClaudeChildTreeReaper {
  const platform = deps.platform ?? process.platform
  const exited = (): boolean => child.leaderExited === true || deps.exited?.() === true
  // Windows reaches the tree through the held root instead, so it takes no descendant snapshot here.
  const snapshots = platform !== 'win32'
  const capture = deps.captureDescendants ?? captureDescendantSnapshot
  // undefined permits capture retries; null invalidates the snapshot after root exit or identity loss.
  let snapshot: DescendantSnapshot | null | undefined
  // A tree seen once has known members that group absence cannot vouch for, even if later discarded.
  let observed = false
  let capturing: Promise<void> | null = null
  let refreshing: Promise<void> | null = null
  let queuedRefresh: Promise<void> | null = null
  let inFlight: Promise<DescendantTreeVerdict> | null = null
  let treeVerdict: DescendantTreeVerdict = 'unverifiable'
  let forcedReapAttempted = false
  let killDelivered = false
  // undefined until the first forced reap reads it; null when that read could not prove the tree.
  let windowsTree: WindowsProcessTreeSnapshot | null | undefined

  function captureOnce(): Promise<void> {
    if (!snapshots) {
      return Promise.resolve()
    }
    if (refreshing) {
      const pending = refreshing
      return pending.then(() => queuedRefresh ?? undefined)
    }
    if (snapshot !== undefined) {
      return Promise.resolve()
    }
    if (capturing) {
      const pending = capturing
      return pending.then(() => queuedRefresh ?? undefined)
    }
    const rootPid = child.pid
    if (!rootPid || exited()) {
      // Root exit reparents descendants, making a missing snapshot final.
      snapshot = exited() ? null : snapshot
      return Promise.resolve()
    }
    capturing = capture(rootPid)
      .catch(() => null)
      .then((captured) => {
        const rootExited = exited()
        const tree = admissibleTree(captured, rootExited)
        if (tree) {
          snapshot = tree
          observed = true
        } else if (rootExited) {
          snapshot = null
        } else {
          // Retry failed reads while the root lives; missing evidence cannot prove an empty tree.
          snapshot = undefined
        }
      })
      .finally(() => {
        capturing = null
      })
    return capturing
  }

  function startRefresh(): Promise<void> {
    if (exited()) {
      return Promise.resolve()
    }
    const rootPid = child.pid
    if (!rootPid) {
      return Promise.resolve()
    }
    const operation = (async () => {
      const captured = await capture(rootPid).catch(() => null)
      if (exited()) {
        return
      }
      const tree = admissibleTree(captured, false)
      if (!tree) {
        return
      }
      if (snapshot === undefined) {
        snapshot = tree
        observed = true
        return
      }
      if (snapshot !== null) {
        // Identity loss invalidates descendant evidence; Node still owns the root handle.
        snapshot = mergeClaudeDescendantSnapshots(snapshot, tree)
      }
    })()
    refreshing = operation
    const clearRefreshing = (): void => {
      if (refreshing === operation) {
        refreshing = null
      }
    }
    void operation.then(clearRefreshing, clearRefreshing)
    return operation
  }

  function queueRefreshAfter(pending: Promise<void>): Promise<void> {
    if (queuedRefresh) {
      return queuedRefresh
    }
    const operation = pending.then(() => {
      if (exited()) {
        return
      }
      return startRefresh()
    })
    queuedRefresh = operation
    const clearQueuedRefresh = (): void => {
      if (queuedRefresh === operation) {
        queuedRefresh = null
      }
    }
    void operation.then(clearQueuedRefresh, clearQueuedRefresh)
    return operation
  }

  async function refresh(): Promise<void> {
    if (!snapshots) {
      return
    }
    const pending = capturing ?? refreshing
    if (pending) {
      await queueRefreshAfter(pending)
      return
    }
    if (queuedRefresh) {
      await queuedRefresh
      return
    }
    try {
      await startRefresh()
    } catch {
      // A refresh is advisory; capture failures leave the prior proof intact.
    }
  }

  async function judgeWindowsTree(rootPid: number): Promise<DescendantTreeVerdict> {
    // The root's pid left with it, so only a snapshot taken while it lived still reaches its tree.
    // Without taskkill's report, each check first ends the members still running as themselves.
    const rootExit = deps.windowsRootExit
    const verifySnapshot = async (): Promise<DescendantTreeVerdict> => {
      if (!windowsTree || !rootExit) {
        return 'unverifiable'
      }
      terminateWindowsProcessTreeMembers(windowsTree)
      // Node reports a just-terminated root's exit asynchronously.
      await waitForProcessExitUntil(rootExit, FORCED_EXIT_MS)
      return exited() ? verifyWindowsProcessTreeGone(windowsTree) : 'unverifiable'
    }
    if (exited()) {
      return verifySnapshot()
    }
    if (rootExit && windowsTree === undefined) {
      // Only before any kill: one would orphan a member's children out of a later snapshot.
      windowsTree = await snapshotWindowsProcessTree(rootPid)
      if (exited()) {
        return verifySnapshot()
      }
    }
    const terminateTree =
      deps.terminateWindowsTree ??
      ((pid: number) => terminateWindowsProcessTree(pid, { site: deps.site }))
    const terminated = await terminateTree(rootPid).catch(() => false)
    killDelivered ||= terminated
    try {
      terminateClaudeRoot({ child, exited })
    } catch {
      // Exact-root cleanup cannot retract successful tree termination.
    }
    // Only taskkill's clean exit reports the whole tree terminated; otherwise a retry after the
    // root's exit checks the snapshot.
    return terminated ? 'exited' : verifySnapshot()
  }

  async function judgeTree(): Promise<DescendantTreeVerdict> {
    const killRoot = (): void => {
      if (!exited()) {
        killDelivered = killProviderWriter(child, snapshot ?? null, deps) || killDelivered
      }
    }
    const rootPid = child.pid
    if (!rootPid) {
      return exited() ? 'exited' : 'unverifiable'
    }
    if (!exited()) {
      forcedReapAttempted = true
    }
    if (!snapshots) {
      return judgeWindowsTree(rootPid)
    }
    await captureOnce()
    if (!snapshot) {
      killRoot()
      return 'unverifiable'
    }
    if (snapshot.descendants.length === 0) {
      // The live-root snapshot had no descendants to reverify.
      killRoot()
      return 'exited'
    }
    // Stopping the root leaves killed children as zombies on macOS; kill it so init can reap them.
    const verdictPromise = deps.terminateDescendants
      ? deps.terminateDescendants(snapshot)
      : terminateDescendantSnapshotWithVerdict(snapshot, {
          requireIdentityBeforeSignal: true
        })
    killRoot()
    return verdictPromise
  }

  return {
    capture: captureOnce,
    refresh,
    reap() {
      if (inFlight) {
        return inFlight
      }
      const attempt = judgeTree()
        .catch((): DescendantTreeVerdict => 'unverifiable')
        .then((verdict) => {
          treeVerdict =
            TREE_VERDICT_TRUST[verdict] > TREE_VERDICT_TRUST[treeVerdict] ? verdict : treeVerdict
          return verdict
        })
      inFlight = attempt
      void attempt.finally(() => {
        if (inFlight === attempt) {
          inFlight = null
        }
      })
      return attempt
    },
    get treeVerdict() {
      return treeVerdict
    },
    get killDelivered() {
      return killDelivered
    },
    get forcedReapAttempted() {
      return forcedReapAttempted
    },
    get treeUnobservable() {
      // Also before a post-exit capture records it: no capture of an exited root is ever admitted.
      return (snapshots ? !observed : !windowsTree) && exited()
    }
  }
}

/** Prove root exit plus descendant exit; Windows also accepts voluntary exit before any forced reap. */
export function proveClaudeChildExit(input: ClaudeChildExitProofInput): Promise<boolean> {
  return proveClaudeChildExitWithReaper(input, () =>
    createClaudeChildTreeReaper(input.managed.child, {
      site: 'claude-structured-child-close',
      exited: () => input.managed.rootVerdict === 'exited'
    })
  )
}
