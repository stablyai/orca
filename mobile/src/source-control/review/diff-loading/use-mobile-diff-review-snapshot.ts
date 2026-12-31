import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { translate } from '../../../i18n/mobile-i18n'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { readHostQueryLive, useHostQuery } from '../../../query/host-query'
import { hostQueryKey } from '../../../query/host-query-key'
import {
  gitStatusOpenKey,
  gitStatusQuery,
  rowsReadAt,
  type GitStatusRead
} from '../../changes/mobile-git-status-query'
import { markBranchBasesStale, sharedBaseRefReads } from '../../branches/branch-base-queries'
import { useUserOpenRead } from '../../../query/user-open-intent'
import { refetchFailedReviewDiffs } from './mobile-diff-review-failed-diff-refetch'
import { readReviewBuildStatus } from './mobile-diff-review-status-read'
import { useReviewCompareTarget } from './use-review-compare-target'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import {
  loadMobileDiffReviewCommit,
  markCommitReviewReloadRead,
  useCommitReviewOpenRead
} from './mobile-diff-review-commit-loader'
import {
  commitReviewState,
  keepCommit,
  keepReviewNotes,
  readOpeningReview
} from './mobile-diff-review-opening'
import type { BranchCompareLoadResult } from './mobile-diff-review-loaders'
import {
  reviewBranchCompareNeedsRead,
  reviewBuildBranchCompareCache,
  type ReviewBranchCompareKey
} from './mobile-diff-review-branch-compare-cache'
import type { MobileDiffReviewQueueFilter } from '../diff-state/mobile-diff-review-queue'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import {
  startMobileDiffReviewSnapshot,
  withMobileDiffReviewBranch
} from './mobile-diff-review-snapshot-loader'

const NO_INPUT = {}
const AWAITING = Symbol('awaiting status')

// The branch section lists the compare's files; a worktree section shows without waiting for it.
function reviewNeedsBranchCompare(filter: MobileDiffReviewQueueFilter): boolean {
  return filter === 'branch' || filter === 'all'
}

type SnapshotInput = {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  worktreeId: string
  commitOid: string | null
  filter: MobileDiffReviewQueueFilter
  setActionError: (message: string | null) => void
}

// Review's files, notes and branch compare, built on the git.status entry Changes shares.
export function useMobileDiffReviewSnapshot(input: SnapshotInput) {
  const { client, connState, hostId, worktreeId, commitOid, filter, setActionError } = input
  const loadGenerationRef = useRef(0)
  const [screenState, setScreenState] = useState<ReviewScreenState>({ kind: 'loading' })
  // When the status read behind the shown queue landed; a newer one reads the open worktree diff again.
  const [statusRevision, setStatusRevision] = useState(0)
  // Bumped by an explicit reload whose status read came back unchanged, so the notes and compare are read again.
  const [reloadNonce, setReloadNonce] = useState(0)
  // A Retry or write with no status copy: the rebuild it causes reads status as a user act.
  const retryBuildRef = useRef(false)
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const statusKey = useMemo(
    () => hostQueryKey(hostId, gitStatusQuery.family, target, NO_INPUT),
    [hostId, target]
  )
  // The same git.status entry Changes shows, so Review opened from it starts from those rows.
  const worktreeReview = worktreeId !== '' && commitOid === null && filter !== 'commit'
  const { data: statusRead, dataUpdatedAt: statusReadAt } = useHostQuery(
    gitStatusQuery,
    { hostId, client },
    target,
    NO_INPUT,
    { enabled: worktreeReview }
  )
  const compare = useReviewCompareTarget({ ...input, target, statusRead })
  useUserOpenRead(gitStatusOpenKey(worktreeId), worktreeReview && client !== null)
  // The status read the shown snapshot was built from; AWAITING while a build waits for its first read.
  const builtFromRef = useRef<GitStatusRead | typeof AWAITING | undefined>(undefined)
  // The compare the current build has read, so a git change that marked it stale rebuilds even when status held.
  const builtCompareRef = useRef<ReviewBranchCompareKey | null>(null)
  const builtTargetRef = useRef<typeof compare.target | null>(null)
  // Reloads after a write wait for the rebuild they cause, so the screen's buttons match the new files.
  const buildWaitersRef = useRef<(() => void)[]>([])
  const settleWaiters = () => {
    for (const settle of buildWaitersRef.current.splice(0)) {
      settle()
    }
  }

  // `sameStatus`: only the compare moved, so worktree diffs keyed to the shown status read still hold.
  const buildSnapshot = useEffectEvent(async (status?: GitStatusRead, sameStatus = false) => {
    // Taken before any early return, so a later reconnect's build never inherits this Retry.
    const retried = retryBuildRef.current
    retryBuildRef.current = false
    const generation = loadGenerationRef.current + 1
    loadGenerationRef.current = generation
    const isCurrent = () => generation === loadGenerationRef.current
    builtCompareRef.current = null
    const shownNotes = screenState.kind === 'ready' ? screenState.comments : null
    try {
      if (!worktreeId) {
        setScreenState({
          kind: 'error',
          message: translate('session.useDiffReviewController.missingWorktree', 'Missing worktree')
        })
        return
      }
      // Shells from before commit diffs drop the commit param when they mount this route themselves.
      if (filter === 'commit' && !commitOid) {
        setScreenState({
          kind: 'unavailable',
          message: translate(
            'session.useDiffReviewController.commitMissing',
            'Update the Orca app to open commit files here.'
          )
        })
        return
      }
      // Keep an existing review through disconnects; only empty screens need the waiting state.
      const keepReady = (fallback: ReviewScreenState) => (prev: ReviewScreenState) =>
        prev.kind === 'ready' ? prev : fallback
      const fail = (err: unknown) => {
        if (isCurrent()) {
          // Failed reconnect reads must not destroy an already loaded review.
          setScreenState(
            keepReady({
              kind: 'error',
              message:
                err instanceof Error
                  ? err.message
                  : translate('session.useDiffReviewController.loadFailed', 'Unable to load review')
            })
          )
        }
      }
      if (!client || connState !== 'connected') {
        markCommitReviewReloadRead(worktreeId, commitOid, reloadNonce)
        setScreenState(
          keepReady({
            kind: 'error',
            message: translate('common.waitingForHost', 'Waiting for your computer…')
          })
        )
        return
      }
      setScreenState(keepReady({ kind: 'loading' }))
      if (commitOid) {
        try {
          const commit = await loadMobileDiffReviewCommit(
            client,
            worktreeId,
            commitOid,
            reloadNonce
          )
          keepCommit(queryClient, hostId, target, commit)
          if (isCurrent()) {
            setScreenState(commitReviewState(commit))
            setActionError(null)
          }
        } catch (err) {
          fail(err)
        }
        return
      }
      // The files are as this read saw them; the unchanged one that may land behind the build moves nothing.
      const builtAt = status && queryClient.getQueryState(statusKey)?.dataUpdatedAt
      // Without a cached read, join the one the status query is making; the compare base starts alongside it.
      // A regular read, not an action's: an effect runs this build, so only a noted open or Retry may wake.
      builtFromRef.current = status ?? AWAITING
      const statusInput = status
        ? Promise.resolve(status)
        : readReviewBuildStatus(queryClient, { hostId, client }, target, retried).then(
            (read) => {
              if (isCurrent()) {
                builtFromRef.current = queryClient.getQueryData<GitStatusRead>(statusKey) ?? read
              }
              return read
            },
            (err: unknown) => {
              if (isCurrent()) {
                builtFromRef.current = undefined
              }
              throw err
            }
          )
      // Once this build's files show, a later compare goes onto the screen, keeping note edits made since.
      // Without a compare (null) the shown one holds until the new one lands.
      let shownBuild = false
      const showBuilt = (state: ReviewScreenState, loaded: BranchCompareLoadResult | null) => {
        const onShown = shownBuild
        shownBuild = true
        if (!sameStatus && !onShown) {
          setStatusRevision(builtAt ?? queryClient.getQueryState(statusKey)?.dataUpdatedAt ?? 0)
        }
        setScreenState((prev) => {
          const held =
            prev.kind === 'ready' ? { result: prev.branchCompare, error: prev.branchError } : null
          const compare = loaded ?? held
          // A save since this build began changed the notes, so its list is newer than the one read here.
          const built =
            state.kind === 'ready' &&
            prev.kind === 'ready' &&
            shownNotes !== null &&
            prev.comments !== shownNotes
              ? { ...state, comments: prev.comments }
              : state
          const base = onShown && prev.kind === 'ready' ? prev : built
          return compare ? withMobileDiffReviewBranch(base, compare, worktreeId) : base
        })
        if (loaded) {
          setActionError(null)
        }
        settleWaiters()
      }
      // A compare a git change marked as it landed is newer than the shown one, so it shows while read again.
      const showStaleCompare = (loaded: BranchCompareLoadResult) =>
        void snapshot.then(
          (state) => isCurrent() && showBuilt(state, loaded),
          () => {}
        )
      const cacheBranchCompare = reviewBuildBranchCompareCache(
        queryClient,
        { hostId, client },
        target,
        {
          isCurrent,
          onStale: showStaleCompare,
          onSettled: (key) => {
            builtCompareRef.current = key
          }
        }
      )
      builtTargetRef.current = compare.target
      const { snapshot, branch } = startMobileDiffReviewSnapshot(client, worktreeId, {
        status: statusInput,
        ...compare.target,
        baseRefs: sharedBaseRefReads(queryClient, { hostId, client }, target),
        cacheBranchCompare
      })
      try {
        // The branch section lists the compare's files; a worktree section shows without it.
        const [state, loaded] = reviewNeedsBranchCompare(filter)
          ? await Promise.all([snapshot, branch])
          : [await snapshot, null]
        if (!isCurrent()) {
          return
        }
        // A write waits for the files it changed, not for the branch compare.
        showBuilt(state, loaded)
        if (!loaded) {
          const settled = await branch
          if (isCurrent()) {
            showBuilt(state, settled)
          }
        }
      } catch (err) {
        fail(err)
      }
    } finally {
      if (isCurrent()) {
        settleWaiters()
      }
    }
  })

  // Open, reconnect and explicit reloads read everything but status, which comes from the shared query.
  useEffect(() => {
    void buildSnapshot(
      worktreeReview ? queryClient.getQueryData<GitStatusRead>(statusKey) : undefined
    )
  }, [client, commitOid, connState, queryClient, reloadNonce, statusKey, worktreeReview])
  useCommitReviewOpenRead(worktreeId, commitOid, client !== null && connState === 'connected')

  // Closing Review ends its build, so a compare it is still reading is not read again for later git changes.
  useEffect(
    () => () => {
      loadGenerationRef.current += 1
      settleWaiters()
    },
    []
  )

  // A status read that changed what Changes shows rebuilds the snapshot; one in flight already brings its own.
  // A read that lands unchanged rebuilds too once a git change marked the shown compare stale; a compare
  // its build has not settled yet is read again by that build.
  const rebuildOnStatusRead = useEffectEvent((read: GitStatusRead) => {
    const built = builtFromRef.current
    if (built === AWAITING) {
      return
    }
    const compare = builtCompareRef.current
    const compareMarked =
      compare !== null && reviewBranchCompareNeedsRead(queryClient, hostId, target, compare)
    if (read !== built) {
      void buildSnapshot(read)
    } else if (compareMarked) {
      void buildSnapshot(read, true)
    }
  })
  useEffect(() => {
    if (worktreeReview && statusRead !== undefined) {
      rebuildOnStatusRead(statusRead)
    }
  }, [statusRead, statusReadAt, worktreeReview])

  // The compare base is read when a snapshot is built; a later setting or PR base change rebuilds without re-reading
  // status, and without bumping the user's reload, so the host's settings arriving never wake a distro.
  const shownCompareKeyRef = useRef(compare.key)
  useEffect(() => {
    if (shownCompareKeyRef.current !== compare.key) {
      shownCompareKeyRef.current = compare.key
      // A PR base confirmed after the build that already used it changes nothing.
      if (builtTargetRef.current !== compare.target) {
        void buildSnapshot(worktreeReview ? queryClient.getQueryData(statusKey) : undefined)
      }
    }
  }, [compare.key, compare.target, queryClient, statusKey, worktreeReview])

  const retryFailedDiff = useCallback(
    () => refetchFailedReviewDiffs(queryClient, hostId, target),
    [hostId, queryClient, target]
  )

  const compareFailed = screenState.kind !== 'ready' || screenState.branchError !== undefined
  // After a write or Retry: read status live so Changes and this screen both see it, then rebuild.
  const loadReviewData = useCallback(async () => {
    if (compareFailed) {
      markBranchBasesStale(queryClient, hostId, target)
    }
    const before = queryClient.getQueryData<GitStatusRead>(statusKey)
    // With no rows yet the rebuild reads status itself, as this Retry's live read.
    if (!client || !worktreeReview || before === undefined) {
      retryBuildRef.current = worktreeReview && client !== null && connState === 'connected'
      setReloadNonce((nonce) => nonce + 1)
      retryFailedDiff()
      return
    }
    try {
      await readHostQueryLive(queryClient, gitStatusQuery, { hostId, client }, target, NO_INPUT, {
        replace: true
      })
    } catch {
      // The status query holds the failure; the rebuild below reports it.
    }
    const rebuilt = new Promise<void>((settle) => buildWaitersRef.current.push(settle))
    // A changed read rebuilds through the status effect; an unchanged one still re-reads the notes.
    if (queryClient.getQueryData<GitStatusRead>(statusKey) === before) {
      setReloadNonce((nonce) => nonce + 1)
    }
    retryFailedDiff()
    await rebuilt
  }, [
    client,
    compareFailed,
    connState,
    hostId,
    queryClient,
    retryFailedDiff,
    statusKey,
    target,
    worktreeReview
  ])

  // The rebuild follows a read by a round trip for the notes; the rows need not wait for it.
  const newer = useMemo((): ReviewScreenState | null => {
    if (!worktreeReview || screenState.kind !== 'ready' || statusRead?.kind !== 'ready') {
      return null
    }
    const { status } = statusRead
    return status !== screenState.status &&
      status.head === screenState.status.head &&
      status.branch === screenState.status.branch
      ? { ...screenState, status }
      : null
  }, [screenState, statusRead, worktreeReview])

  useEffect(() => {
    if (screenState.kind === 'ready' && !screenState.commit) {
      keepReviewNotes(queryClient, hostId, target, screenState)
    }
  }, [hostId, queryClient, screenState, target])
  const opens =
    screenState.kind === 'loading' || (screenState.kind === 'error' && connState !== 'connected')
  const opening = useMemo(() => {
    const review =
      opens && (commitOid || statusRead)
        ? readOpeningReview(queryClient, hostId, target, commitOid)
        : null
    const at = queryClient.getQueryState(statusKey)?.dataUpdatedAt ?? 0
    return review && { review, at }
  }, [commitOid, hostId, opens, queryClient, statusKey, statusRead, target])
  const shown = newer ?? screenState

  return {
    screenState: shown,
    setScreenState,
    /** What the screen draws: the review, or what is known of it while its own reads are out. */
    review: shown.kind === 'ready' ? shown : (opening?.review ?? null),
    // What the rebuild from this read will set, so the diff is read once for it.
    statusRevision: newer ? statusReadAt : (opening?.at ?? statusRevision),
    // A past commit has none: it can't change.
    readAt: worktreeReview ? rowsReadAt(statusRead, statusReadAt) : null,
    target,
    loadReviewData
  }
}
