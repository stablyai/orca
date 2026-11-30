import type { AppState } from '@/store/types'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { isIndexKey } from '@/store/record-transitions/keyed-record-index-keys'
import { graphState } from './graph-state'
import type { BucketProjectionCache, BucketProjectionCacheEntry } from './types'

function projectTerminalTabBucket(tabs: NonNullable<AppState['tabsByWorktree'][string]>): string {
  // Exclude main-derived terminal `title`; main already tracks each PTY's live OSC title for mobile frames.
  return JSON.stringify(
    tabs.map((tab) => ({
      id: tab.id,
      quickCommandLabel: tab.quickCommandLabel,
      aiVaultTitle: tab.aiVaultTitle,
      generatedTitle: tab.generatedTitle,
      customTitle: tab.customTitle,
      launchAgent: tab.launchAgent
    }))
  )
}

function projectUnifiedTabBucket(
  tabs: NonNullable<AppState['unifiedTabsByWorktree'][string]>
): string {
  // Exclude main-derived terminal `label` so terminal title ticks do not republish the window graph.
  return JSON.stringify(
    tabs.map((tab) => ({
      id: tab.id,
      entityId: tab.entityId,
      groupId: tab.groupId,
      worktreeId: tab.worktreeId,
      executionHostId: tab.executionHostId,
      contentType: tab.contentType,
      ...(tab.contentType === 'terminal' ? {} : { label: tab.label }),
      generatedLabel: tab.generatedLabel,
      aiVaultTitle: tab.aiVaultTitle,
      quickCommandLabel: tab.quickCommandLabel,
      customLabel: tab.customLabel,
      color: tab.color,
      sortOrder: tab.sortOrder,
      createdAt: tab.createdAt,
      isPreview: tab.isPreview,
      isPinned: tab.isPinned,
      agentSessionAgent: tab.agentSessionAgent,
      viewMode: tab.viewMode,
      lastFocusedAt: tab.lastFocusedAt
    }))
  )
}

function projectionEntry<TBucket>(
  worktreeId: string,
  bucket: TBucket,
  previous: BucketProjectionCacheEntry<TBucket> | undefined,
  projectBucket: (bucket: TBucket) => string
): BucketProjectionCacheEntry<TBucket> {
  if (previous?.bucket === bucket) {
    return previous
  }
  return { worktreeId, bucket, projection: projectBucket(bucket) }
}

function buildBucketProjectionRevision<
  TSource extends Readonly<Record<string, TBucket | undefined>>,
  TBucket
>(
  source: TSource,
  cached: BucketProjectionCache<TSource, TBucket> | null,
  setCache: (next: BucketProjectionCache<TSource, TBucket>) => void,
  projectBucket: (bucket: TBucket) => string
): number {
  if (cached?.source === source) {
    return cached.revision
  }
  const changes = cached ? readRecordChanges(source, cached.source) : null
  // Records list integer-like keys first, which an appended Map entry can't mirror; rebuild then.
  if (cached && changes?.kind === 'addressed' && !changes.added.some(isIndexKey)) {
    // Annotated writes name the buckets they replaced; reproject only those.
    let changed = changes.added.length > 0 || changes.deleted.size > 0
    // Surviving keys stay in place; added ones follow in source order, as the record holds them.
    const added = new Set(changes.added)
    const replaced = [...changes.keys].filter((key) => !added.has(key))
    for (const worktreeId of [...replaced, ...changes.added]) {
      const previous = cached.entries.get(worktreeId)
      const bucket = Object.hasOwn(source, worktreeId) ? source[worktreeId] : undefined
      if (!bucket) {
        cached.entries.delete(worktreeId)
        continue
      }
      const entry = projectionEntry(worktreeId, bucket, previous, projectBucket)
      changed ||= entry.projection !== previous?.projection
      cached.entries.set(worktreeId, entry)
    }
    cached.source = source
    cached.revision += changed ? 1 : 0
    return cached.revision
  }
  const entries = new Map<string, BucketProjectionCacheEntry<TBucket>>()
  const previousOrder = cached ? [...cached.entries.values()] : []
  let changed = !cached
  let index = 0
  for (const [worktreeId, bucket] of Object.entries(source)) {
    if (!bucket) {
      continue
    }
    const prior = previousOrder[index++]
    const entry = projectionEntry(
      worktreeId,
      bucket,
      cached?.entries.get(worktreeId),
      projectBucket
    )
    changed ||= prior?.worktreeId !== worktreeId || prior.projection !== entry.projection
    entries.set(worktreeId, entry)
  }
  changed ||= index !== previousOrder.length
  const revision = (cached?.revision ?? 0) + (changed ? 1 : 0)
  setCache({ source, entries, revision })
  return revision
}

/** A revision that moves only when a non-main-derived mobile-visible tab field, or the workspace set or order, changed. */
export function buildRuntimeMobileTabsProjection(
  tabsByWorktree: AppState['tabsByWorktree']
): number {
  return buildBucketProjectionRevision(
    tabsByWorktree,
    graphState.cachedTabsProjection,
    (next) => {
      graphState.cachedTabsProjection = next
    },
    projectTerminalTabBucket
  )
}

/** A revision that moves when unified tab layout/metadata changes, ignoring main-derived terminal labels. */
export function buildRuntimeMobileUnifiedTabsProjection(
  unifiedTabsByWorktree: AppState['unifiedTabsByWorktree']
): number {
  return buildBucketProjectionRevision(
    unifiedTabsByWorktree,
    graphState.cachedUnifiedTabsProjection,
    (next) => {
      graphState.cachedUnifiedTabsProjection = next
    },
    projectUnifiedTabBucket
  )
}

/** Full uncached projection signature for test parity checks against the incremental caches. */
export function computeFullRuntimeMobileTabsProjectionSignature(
  tabsByWorktree: AppState['tabsByWorktree']
): string {
  return Object.entries(tabsByWorktree)
    .map(([worktreeId, tabs]) => `${JSON.stringify(worktreeId)}:${projectTerminalTabBucket(tabs)}`)
    .join(',')
}

/** Full uncached unified-tab projection signature for test parity checks against the incremental cache. */
export function computeFullRuntimeMobileUnifiedTabsProjectionSignature(
  unifiedTabsByWorktree: AppState['unifiedTabsByWorktree']
): string {
  return Object.entries(unifiedTabsByWorktree)
    .map(([worktreeId, tabs]) => `${JSON.stringify(worktreeId)}:${projectUnifiedTabBucket(tabs)}`)
    .join(',')
}
