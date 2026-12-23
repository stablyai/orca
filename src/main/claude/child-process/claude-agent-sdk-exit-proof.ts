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
  createWindowsProcessTreeJudge,
  type WindowsProcessIdentity,
  type WindowsProcessTreeJobControls
} from '../../windows/windows-process-tree-identity'
import { mergeClaudeDescendantSnapshots } from './claude-child-tree-snapshot'
import { terminateClaudeRoot } from './claude-child-root-termination'
import { killProviderWriter } from '../../provider-process/provider-process-teardown'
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

type ReapableChild = Pick<ProviderChild, 'pid' | 'kill' | 'leaderExited' | 'groupVerdict'> &
  Partial<
    Pick<
      ProviderChild,
      'connected' | 'refreshProtected' | 'requestNativeClose' | 'remainingRefreshMs'
    >
  >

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
  /** Controls for the relay's Windows kill-on-close job during forced tree verification. */
  windowsJob?: WindowsProcessTreeJobControls
  /** Root identity captured at spawn while its handle was held, for a late post-exit snapshot. */
  windowsRootIdentity?: WindowsProcessIdentity | null
  /** Upper bound recorded while the root handle still held its PID, before CloseHandle. */
  windowsRootHandleReleasedAtMs?: () => number | null
  log?: (event: string, details?: Record<string, unknown>) => void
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
  const windowsJudge = createWindowsProcessTreeJudge({
    site: deps.site,
    rootExit: deps.windowsRootExit,
    forcedExitMs: FORCED_EXIT_MS,
    exited,
    terminateTree:
      deps.terminateWindowsTree ??
      ((pid: number) => terminateWindowsProcessTree(pid, { site: deps.site })),
    terminateRoot: () => terminateClaudeRoot({ child, exited }),
    job: deps.windowsJob,
    rootIdentity: deps.windowsRootIdentity,
    rootHandleReleasedAtMs: deps.windowsRootHandleReleasedAtMs,
    log: deps.log,
    onKillDelivered: () => {
      killDelivered = true
    }
  })

  function captureOnce(): Promise<void> {
    if (!snapshots) {
      return Promise.resolve()
    }
    if (refreshing) {
      return refreshing.then(() => queuedRefresh ?? undefined)
    }
    if (snapshot !== undefined) {
      return Promise.resolve()
    }
    if (capturing) {
      return capturing.then(() => queuedRefresh ?? undefined)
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
    const rootPid = child.pid
    if (exited() || !rootPid) {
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
    const operation = pending.then(() => (exited() ? undefined : startRefresh()))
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
      return windowsJudge.judge(rootPid)
    }
    if (child.refreshProtected) {
      void (child.requestNativeClose ? child.requestNativeClose('reap') : child.kill('SIGKILL'))
      await captureOnce()
      if (!snapshot || snapshot.descendants.length === 0) {
        return child.groupVerdict === 'exited' || (snapshot && exited()) ? 'exited' : 'unverifiable'
      }
      const fb = child.connected === false || child.groupVerdict === 'exited'
      const waitMs = fb && !exited() ? (child.remainingRefreshMs?.() ?? 0) : 0
      await (waitMs > 0 ? new Promise((r) => setTimeout(r, waitMs)) : undefined)
      const opts = { requireIdentityBeforeSignal: true, ...(fb ? {} : { sendSignal: () => {} }) }
      return fb && deps.terminateDescendants
        ? deps.terminateDescendants(snapshot)
        : terminateDescendantSnapshotWithVerdict(snapshot, opts)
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
      const nativeAbsent = child.refreshProtected === true && child.groupVerdict === 'exited'
      return (
        (snapshots ? !observed && !nativeAbsent : windowsJudge.isUnobservable(child.pid)) &&
        exited()
      )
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
