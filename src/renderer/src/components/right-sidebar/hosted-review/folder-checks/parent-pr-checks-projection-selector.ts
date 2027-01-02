import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { reviewRepositoryOf } from '@/lib/source-control/review/review-owner'
import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'
import { buildParentPrChecksProjection, buildParentPrChecksRow } from './parent-pr-checks-rows'
import type {
  BuildParentPrChecksRowsArgs,
  ParentPrChecksProjection,
  ParentPrChecksRow
} from './parent-pr-checks-row-types'

type ReviewCacheState = Pick<AppState, 'checksCache' | 'hostedReviewCache' | 'prCache'>
type ReviewCacheName = keyof ReviewCacheState
type ProjectionInputs = Omit<
  BuildParentPrChecksRowsArgs,
  'checksCache' | 'hostedReviewCache' | 'prCache'
>
type CacheDependency = {
  cacheName: ReviewCacheName
  key: string
  value: unknown
}
type TrackedRow = { dependencies: CacheDependency[]; row: ParentPrChecksRow }

function selectCacheReferences(state: ReviewCacheState): ReviewCacheState {
  // Pick narrows the type, not the object received from the store.
  return {
    hostedReviewCache: state.hostedReviewCache,
    prCache: state.prCache,
    checksCache: state.checksCache
  }
}

function trackCacheReads<K extends ReviewCacheName>(
  state: ReviewCacheState,
  cacheName: K,
  dependencies: CacheDependency[]
): ReviewCacheState[K] {
  return new Proxy(state[cacheName], {
    get: (target, property, receiver) => {
      const value = Reflect.get(target, property, receiver)
      if (typeof property === 'string') {
        dependencies.push({ cacheName, key: property, value })
      }
      return value
    }
  })
}

function dependenciesAreCurrent(
  state: ReviewCacheState,
  previousState: ReviewCacheState,
  dependencies: readonly CacheDependency[]
): boolean {
  return dependencies.every(
    ({ cacheName, key, value }) =>
      state[cacheName] === previousState[cacheName] || state[cacheName][key] === value
  )
}

function cacheReferencesAreCurrent(
  state: ReviewCacheState,
  previousState: ReviewCacheState
): boolean {
  return (
    state.hostedReviewCache === previousState.hostedReviewCache &&
    state.prCache === previousState.prCache &&
    state.checksCache === previousState.checksCache
  )
}

export function createParentPrChecksProjectionSelector({
  worktrees,
  repos,
  ...inputs
}: ProjectionInputs): (state: ReviewCacheState) => ParentPrChecksProjection {
  const repoMap = getIndexedRepoMap(repos)
  let cached: {
    cacheReferences: ReviewCacheState
    trackedRows: TrackedRow[]
    projection: ParentPrChecksProjection
  } | null = null

  return (state) => {
    const previous = cached
    if (previous && cacheReferencesAreCurrent(state, previous.cacheReferences)) {
      return previous.projection
    }

    // Revalidation replaces entries one at a time; rebuild only the rows that read a changed entry.
    const trackedRows = worktrees.map((worktree, index) => {
      const tracked = previous?.trackedRows[index]
      if (
        previous &&
        tracked &&
        dependenciesAreCurrent(state, previous.cacheReferences, tracked.dependencies)
      ) {
        return tracked
      }
      const dependencies: CacheDependency[] = []
      const row = buildParentPrChecksRow({
        ...inputs,
        worktree,
        repo: reviewRepositoryOf(repoMap, worktree),
        hostedReviewCache: trackCacheReads(state, 'hostedReviewCache', dependencies),
        prCache: trackCacheReads(state, 'prCache', dependencies),
        checksCache: trackCacheReads(state, 'checksCache', dependencies)
      })
      const isUnchanged = tracked && structuralValuesEqualIgnoringUndefined(tracked.row, row)
      return { dependencies, row: isUnchanged ? tracked.row : row }
    })
    const projection =
      previous && trackedRows.every(({ row }, index) => row === previous.trackedRows[index]?.row)
        ? previous.projection
        : buildParentPrChecksProjection(trackedRows.map(({ row }) => row))
    cached = { cacheReferences: selectCacheReferences(state), trackedRows, projection }
    return projection
  }
}
