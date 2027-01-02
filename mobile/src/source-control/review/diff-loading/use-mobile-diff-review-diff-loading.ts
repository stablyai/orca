import { useEffect, useMemo, useState } from 'react'
import {
  hashKey,
  useQueryClient,
  type QueryClient,
  type UseQueryResult
} from '@tanstack/react-query'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  loadMobileDiffReviewDiff,
  mobileReviewDiffInput,
  type MobileReviewDiffInput
} from './mobile-diff-review-loaders'
import { shouldIgnoreTrimWhitespace } from '#shared/source-control/diff/diff-whitespace'
import { useMobileSourceControlSettings } from '../../settings/mobile-source-control-settings'
import {
  defineHostQuery,
  prefetchHostQuery,
  readHostQueryLive,
  useHostQuery
} from '../../../query/host-query'
import { hostQueryAskedBefore } from '../../../query/host-query-ask-order'
import { hostQueryKey, type HostQueryTarget } from '../../../query/host-query-key'
import { noteUserOpen, takeUserOpen } from '../../../query/user-open-intent'
import { reviewDiffOpenKey } from './mobile-diff-review-open-intent'
import { useKeptByKey } from '../../../hooks/use-kept-by-key'
import { gitStatusQuery } from '../../changes/mobile-git-status-query'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import { moveMobileDiffReviewSelection } from '../diff-state/mobile-diff-review-selection'
import type {
  ReviewDiffLine,
  ReviewDiffState,
  ReviewReadyState
} from '../diff-state/mobile-diff-review-screen-model'

const PREFETCH_IDLE_DELAY_MS = 350
const PREFETCH_BETWEEN_NEIGHBOURS_MS = 150
const MAX_PREFETCH_ITEM_CHANGES = 400
const MAX_PREFETCH_ACTIVE_LINES = 1_000
const MAX_PREFETCH_ACTIVE_CHARS = 120_000
const HEAVY_DIFF_PATH_PATTERN =
  /\.(?:min|bundle)\.(?:js|mjs|cjs|css)$|\.(?:map|snap)$|\.generated\.[^/]+$/i

export const isLikelyHeavyDiffItem = (item: MobileDiffReviewQueueItem): boolean =>
  item.isGeneratedOrLockFile ||
  HEAVY_DIFF_PATH_PATTERN.test(item.filePath) ||
  (item.area === 'untracked' && item.added === undefined && item.removed === undefined) ||
  (item.added ?? 0) + (item.removed ?? 0) > MAX_PREFETCH_ITEM_CHANGES

function exceedsPrefetchCharBudget(lines: readonly ReviewDiffLine[]): boolean {
  let total = 0
  for (const line of lines) {
    total += line.text.length
    if (total > MAX_PREFETCH_ACTIVE_CHARS) {
      return true
    }
  }
  return false
}

const isActiveDiffHeavy = (item: MobileDiffReviewQueueItem, data: ReviewDiffState): boolean =>
  data.kind === 'ready' &&
  (isLikelyHeavyDiffItem(item) ||
    data.truncated ||
    data.lines.length > MAX_PREFETCH_ACTIVE_LINES ||
    exceedsPrefetchCharBudget(data.lines))

const fetchReviewDiff = (
  client: RpcClient,
  target: HostQueryTarget,
  input: MobileReviewDiffInput
) =>
  loadMobileDiffReviewDiff(
    client,
    target.worktree ?? '',
    input,
    takeUserOpen(reviewDiffOpenKey(target.worktree ?? ''))
  )

// Branch and commit diffs are named by their oids, so a cached answer never goes stale.
// `deleted` is the loader's stand-in for a refused read, which may be transient, so it is read again.
const fixedDiffQuery = defineHostQuery({
  family: 'git.diff',
  staleTime: (query) => (query.state.data?.kind === 'deleted' ? 0 : Infinity),
  fetch: fetchReviewDiff
})

// Fills the entry the open file reads. The user has not picked this file, so it never starts a distro.
export const neighbourDiffQuery = defineHostQuery({
  ...fixedDiffQuery,
  fetch: (client: RpcClient, target: HostQueryTarget, input: MobileReviewDiffInput) =>
    loadMobileDiffReviewDiff(client, target.worktree ?? '', input)
})

// Worktree files move under agents: a seen diff paints at once and is read again behind it, unless a touch or the
// file before it just did.
const worktreeDiffQuery = defineHostQuery({
  family: 'git.diff',
  staleTime: (query) => (query.state.data?.kind === 'deleted' ? 0 : 3_000),
  fetch: fetchReviewDiff
})

const KEPT_DIFFS = 20
const KEPT_DIFF_CHARS = 4_000_000

function diffChars(data: ReviewDiffState | undefined): number {
  if (data?.kind === 'image') {
    return data.dataUri.length
  }
  if (data?.kind !== 'ready') {
    return 0
  }
  const texts = data.unstagedDiffContent ?? []
  return [...texts, ...data.lines.map((line) => line.text)].reduce(
    (total, text) => total + text.length,
    0
  )
}

/** Drops the oldest diffs no screen shows, past what is worth holding for a second look. */
export function trimKeptDiffs(queryClient: QueryClient): void {
  const cache = queryClient.getQueryCache()
  const idle = cache
    .findAll({
      type: 'inactive',
      fetchStatus: 'idle',
      predicate: ({ queryKey }) => queryKey[0] === 'orca' && queryKey[2] === fixedDiffQuery.family
    })
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
  let chars = 0
  idle.forEach((query, index) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the family's own queries write it.
    chars += diffChars(query.state.data as ReviewDiffState | undefined)
    if (index >= KEPT_DIFFS || chars > KEPT_DIFF_CHARS) {
      cache.remove(query)
    }
  })
}

type DiffLoadingInput = {
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  target: HostQueryTarget
  currentItem: MobileDiffReviewQueueItem | null
  /** The files Next and Previous step through, and where the open one sits. */
  filteredQueue: readonly MobileDiffReviewQueueItem[]
  currentIndex: number
  /** What the screen draws, or null before anything is known. */
  review: ReviewReadyState | null
  /** When the newest status read landed. */
  statusReadAt: number
}

// Seen files reopen from the document's cache; a loaded diff stays through transport blips.
export function useMobileDiffReviewDiffLoading(input: DiffLoadingInput): {
  diffState: ReviewDiffState
  readLatestDiff: () => Promise<ReviewDiffState>
} {
  const t = useMobileTranslation()
  const { hostId, client, connState, target, currentItem, filteredQueue, currentIndex } = input
  const { review, statusReadAt } = input
  const { diffShowWhitespace } = useMobileSourceControlSettings(hostId, client, connState).settings
  const queryClient = useQueryClient()
  // useHostQuery keys by value, so a viewed tick that rebuilds the item reuses the same diff.
  const diffInputFor = (item: MobileDiffReviewQueueItem | null) =>
    item && review
      ? mobileReviewDiffInput(item, {
          branchCompare: review.branchCompare,
          commit: review.commit ?? null,
          ignoreTrimWhitespace: shouldIgnoreTrimWhitespace(diffShowWhitespace)
        })
      : null
  const diffInput = diffInputFor(currentItem)
  const connected = connState === 'connected'
  const diff = useHostQuery(
    diffInput !== null && diffInput.contentId !== null ? worktreeDiffQuery : fixedDiffQuery,
    { hostId, client },
    target,
    diffInput ?? NO_DIFF,
    { enabled: diffInput !== null && connected }
  )
  const openKey = reviewDiffOpenKey(target.worktree ?? '')
  const openItemKey = currentItem?.key
  const answered = connected && diff.isFetched && !diff.isFetching
  const refused = answered && (diff.error !== null || diff.data?.kind === 'deleted')
  const { refetch } = diff
  // An edit can leave the file's counts as they were, so a diff asked for before the newest status is read again
  // behind the shown lines.
  const movesWithStatus = diffInput !== null && diffInput.contentId !== null
  const diffHash = hashKey(
    hostQueryKey(hostId, worktreeDiffQuery.family, target, diffInput ?? NO_DIFF)
  )
  const statusHash = hashKey(hostQueryKey(hostId, gitStatusQuery.family, target, {}))
  useEffect(() => {
    if (movesWithStatus && answered && hostQueryAskedBefore(queryClient, diffHash, statusHash)) {
      void refetch()
    }
  }, [answered, diffHash, movesWithStatus, queryClient, refetch, statusHash, statusReadAt])
  // Runs after the query's own effect, whose read takes a pick. A pick still noted here was shown from cache, or
  // joined a prefetch; if the host refused that one, read again as the user's act.
  useEffect(() => {
    if (answered && takeUserOpen(openKey) && refused) {
      noteUserOpen(openKey)
      void refetch()
    }
  }, [answered, openItemKey, openKey, refetch, refused])
  useEffect(() => () => void takeUserOpen(openKey), [openKey])
  const activeHeavy = useMemo(
    () =>
      currentItem !== null && diff.data !== undefined && isActiveDiffHeavy(currentItem, diff.data),
    [currentItem, diff.data]
  )
  // After the open file settles, read small adjacent files one at a time so stepping paints quickly without flooding the bridge.
  const neighbours: MobileReviewDiffInput[] = []
  if (currentItem && !activeHeavy) {
    const seen = new Set<string>([currentItem.key])
    for (const direction of ['next', 'previous'] as const) {
      const { index } = moveMobileDiffReviewSelection(
        filteredQueue,
        { key: currentItem.key, index: currentIndex },
        direction
      )
      const candidate = filteredQueue[index] ?? null
      if (!candidate || seen.has(candidate.key) || isLikelyHeavyDiffItem(candidate)) {
        continue
      }
      seen.add(candidate.key)
      const candidateInput = diffInputFor(candidate)
      if (candidateInput) {
        neighbours.push(candidateInput)
      }
    }
  }
  useEffect(() => trimKeptDiffs(queryClient), [diff.data, queryClient])
  const settled = connected && diff.data !== undefined && !diff.isFetching
  const prefetchPlan = useKeptByKey(hashKey([target, neighbours]), { target, neighbours })
  useEffect(() => {
    if (!settled || !client || prefetchPlan.neighbours.length === 0) {
      return
    }
    let cancelled = false
    let rafId: number | null = null
    let timerId: ReturnType<typeof setTimeout> | null = null

    const waitMs = (ms: number) =>
      new Promise<void>((resolve) => {
        timerId = setTimeout(() => {
          timerId = null
          resolve()
        }, ms)
      })
    const run = async () => {
      await waitMs(PREFETCH_IDLE_DELAY_MS)
      for (let index = 0; index < prefetchPlan.neighbours.length && !cancelled; index += 1) {
        // All diff queries share a key and loader; prefetchHostQuery skips current entries and joins in-flight reads.
        await prefetchHostQuery(
          queryClient,
          neighbourDiffQuery,
          { hostId, client },
          prefetchPlan.target,
          prefetchPlan.neighbours[index]!
        )
        trimKeptDiffs(queryClient)
        if (!cancelled && index + 1 < prefetchPlan.neighbours.length) {
          await waitMs(PREFETCH_BETWEEN_NEIGHBOURS_MS)
        }
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null
        if (!cancelled) {
          void run()
        }
      })
    } else {
      void run()
    }
    return () => {
      cancelled = true
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      if (timerId !== null) {
        clearTimeout(timerId)
      }
    }
  }, [settled, client, hostId, queryClient, prefetchPlan])
  // A status that moved the open file re-keys its diff; keep its lines on screen until the new answer lands.
  const [lastShown, setLastShown] = useState<ReviewDiffState | null>(null)
  if (diff.data && diff.data !== lastShown) {
    setLastShown(diff.data)
  }

  const diffState =
    currentItem && diffInput
      ? shownDiffState(currentItem.key, diff, lastShown, connected, t)
      : IDLE_DIFF
  return {
    diffState,
    // Edits to the files send no event, so a note asks for its file again before it takes a line number.
    readLatestDiff: async () =>
      movesWithStatus && client?.getState() === 'connected'
        ? readHostQueryLive(queryClient, worktreeDiffQuery, { hostId, client }, target, diffInput, {
            replace: true
          })
        : diffState
  }
}

const IDLE_DIFF: ReviewDiffState = { kind: 'idle' }

function shownDiffState(
  itemKey: string,
  diff: Pick<UseQueryResult<ReviewDiffState>, 'data' | 'error' | 'isFetching'>,
  lastShown: ReviewDiffState | null,
  connected: boolean,
  t: Translate
): ReviewDiffState {
  // Older lines stand in only while the new read is out or the desktop is away, never for a failed one.
  const failed = connected && diff.error !== null && !diff.isFetching
  const shown =
    diff.data ??
    (!failed && lastShown && 'itemKey' in lastShown && lastShown.itemKey === itemKey
      ? lastShown
      : undefined)
  if (shown) {
    return shown
  }
  if (!connected) {
    return {
      kind: 'error',
      itemKey,
      message: t('common.waitingForHost', 'Waiting for your computer…')
    }
  }
  if (diff.error && !diff.isFetching) {
    return {
      kind: 'error',
      itemKey,
      message:
        diff.error.message ||
        t('session.useDiffReviewDiffLoading.loadFailed', 'Unable to load diff')
    }
  }
  return { kind: 'loading', itemKey }
}

const NO_DIFF: MobileReviewDiffInput = {
  itemKey: '',
  scope: 'unstaged',
  filePath: '',
  oldPath: null,
  deleted: false,
  changedSinceStaged: false,
  contentId: null,
  baseRef: null,
  baseOid: null,
  headOid: null,
  mergeBase: null,
  commitOid: null,
  parentOid: null,
  ignoreTrimWhitespace: false
}
