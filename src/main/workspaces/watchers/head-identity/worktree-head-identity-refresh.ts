import { basename } from 'node:path'
import {
  hasLiveFullWindowOrFallback,
  type BroadcastableWindow
} from '../../../host/full-window-broadcast-port'
import type { WorktreeHeadIdentity } from '#shared/worktree/types'
import { patchWorktreeCatalogHeads } from '../../catalog/repo-worktree-catalog-owner'
import { notifyWorktreeHeadIdentitiesChanged } from '../../catalog/worktree-change-notifications'
import {
  createWorktreeHeadIdentityCache,
  readGitCommonHeadIdentities,
  type WorktreeHeadIdentityCache
} from './worktree-head-identity-reader'
import { publishedHeadIdentity } from './worktree-head-identity-rebaseline'
import {
  EMPTY_HEAD_IDENTITY_SCOPE,
  FULL_HEAD_IDENTITY_SCOPE,
  headIdentityEntryKey,
  isEmptyHeadIdentityScope,
  mergeHeadIdentityScopes,
  type WorktreeHeadIdentityScope
} from './worktree-head-identity-scope'
import type { WorktreeBaseRepoWatchConfig } from '../base-directory/worktree-base-directory-event-filter'

type HeadIdentityWatchHost = {
  path: string
  repos: ReadonlyMap<string, Pick<WorktreeBaseRepoWatchConfig, 'primaryCheckoutPath'>>
  mainWindow: BroadcastableWindow | null
  disposed: boolean
}

// Keys stay with the callback: merging into a full scope drops entry names.
type UnverifiedHeadFallback = {
  entryKeys: ReadonlySet<string>
  primary: boolean
  /** A packed-refs pass can evict any cached entry, not only named ones. */
  anyEntry: boolean
  run: () => void
  /** `fresh` holds this pass's re-read heads for the callback's own entries, moved or not. */
  onVerified?: (
    changed: readonly WorktreeHeadIdentity[],
    fresh: readonly WorktreeHeadIdentity[]
  ) => void
  /** Changes already committed to `state.baseline` by an overlapping earlier pass while this callback waited. */
  absorbedChanged?: Map<string, WorktreeHeadIdentity>
}

export type WorktreeHeadIdentityRefreshState = {
  /** worktreePath → `${head} ${branch}` from the last metadata-file read. */
  baseline: Map<string, string> | null
  cache: WorktreeHeadIdentityCache
  lastFullReadAtMs: number
  inFlight: boolean
  queuedScope: WorktreeHeadIdentityScope | null
  queuedEmit: boolean
  /** Callers whose freshness depends on the next pass publishing their entries' heads. */
  queuedUnverified: UnverifiedHeadFallback[]
  /** One-shot catch-up armed only by a scoped pass; see `scheduleRebaseline`. */
  rebaselineTimer: ReturnType<typeof setTimeout> | null
  /** A pass dropped a cached entry and no re-list has followed; the next packed-refs request owes one. */
  evictedSinceRelist: boolean
}

// External update-ref can bypass scoped watcher events; full rereads bound missed heads and scoping mistakes.
const HEAD_IDENTITY_FULL_REBASELINE_INTERVAL_MS = 60_000

export function createWorktreeHeadIdentityRefreshState(): WorktreeHeadIdentityRefreshState {
  return {
    baseline: null,
    cache: createWorktreeHeadIdentityCache(),
    lastFullReadAtMs: 0,
    inFlight: false,
    queuedScope: null,
    queuedEmit: false,
    queuedUnverified: [],
    rebaselineTimer: null,
    evictedSinceRelist: false
  }
}

export function disposeWorktreeHeadIdentityRefreshState(
  state: WorktreeHeadIdentityRefreshState
): void {
  clearTimeout(state.rebaselineTimer ?? undefined)
  state.rebaselineTimer = null
}

/** Scoped passes arm one catch-up timer; full passes disarm it, leaving idle repos unscheduled. */
function scheduleRebaseline(
  host: HeadIdentityWatchHost,
  state: WorktreeHeadIdentityRefreshState
): void {
  disposeWorktreeHeadIdentityRefreshState(state)
  if (host.disposed || !hasLiveFullWindowOrFallback(host.mainWindow)) {
    return
  }
  const dueInMs = Math.max(
    0,
    state.lastFullReadAtMs + HEAD_IDENTITY_FULL_REBASELINE_INTERVAL_MS - Date.now()
  )
  const timer = setTimeout(() => {
    state.rebaselineTimer = null
    // No structural refresh accompanies this timer; emit corrections rather than silently rebaselining.
    void refreshWorktreeHeadIdentities(host, state, true, FULL_HEAD_IDENTITY_SCOPE)
  }, dueInMs)
  timer.unref?.()
  state.rebaselineTimer = timer
}

export function primaryCheckoutPathOf(
  host: Pick<HeadIdentityWatchHost, 'repos'>
): string | undefined {
  for (const config of host.repos.values()) {
    if (config.primaryCheckoutPath) {
      return config.primaryCheckoutPath
    }
  }
  return undefined
}

function headIdentitySignature(identity: { head: string; branch: string | null }): string {
  return `${identity.head} ${identity.branch ?? ''}`
}

// An earlier callback-less pass (commit reflog, rebaseline) can absorb this callback's move into the
// baseline, so a diff alone could leave that row stale in the catalog; patch from the heads re-read now.
function freshIdentitiesFor(
  state: WorktreeHeadIdentityRefreshState,
  fallback: UnverifiedHeadFallback,
  identities: readonly WorktreeHeadIdentity[],
  fullPass: boolean
): WorktreeHeadIdentity[] {
  // A full pass re-reads every entry; a scoped pass re-reads at least the callback's entries.
  if (fullPass) {
    return [...identities]
  }
  const fresh: WorktreeHeadIdentity[] =
    fallback.primary && state.cache.primary ? [publishedHeadIdentity(state.cache.primary)] : []
  for (const [name, identity] of state.cache.entries) {
    if (fallback.entryKeys.has(headIdentityEntryKey(name))) {
      fresh.push(publishedHeadIdentity(identity))
    }
  }
  return fresh
}

type HeadIdentityPass = {
  complete: boolean
  headlessEntryKeys: ReadonlySet<string>
  evictedEntryKeys: ReadonlySet<string>
  primaryHeadless: boolean
  changed: readonly WorktreeHeadIdentity[]
  identities: readonly WorktreeHeadIdentity[]
}

function headBaselineAfter(
  baseline: ReadonlyMap<string, string> | null,
  identities: readonly WorktreeHeadIdentity[],
  complete: boolean
): Map<string, string> {
  // Preserve unseen rows so recovered listings do not falsely report every head as changed.
  const nextBaseline = complete ? new Map<string, string>() : new Map(baseline ?? [])
  for (const identity of identities) {
    nextBaseline.set(identity.worktreePath, headIdentitySignature(identity))
  }
  return nextBaseline
}

function publishHeadMoves(host: HeadIdentityWatchHost, changed: WorktreeHeadIdentity[]): void {
  for (const repoId of changed.length > 0 ? host.repos.keys() : []) {
    // A commit moves no HEAD file, so nothing else tells the cached rows that the CLI and phones read.
    patchWorktreeCatalogHeads(repoId, changed)
    notifyWorktreeHeadIdentitiesChanged(host.mainWindow, repoId, changed)
  }
}

// Carry moves committed to `state.baseline` by this pass into callbacks queued mid-pass so
// their follow-up pass does not observe `changed = []` and drop the catalog patch.
function carryMovesInto(
  queuedUnverified: readonly UnverifiedHeadFallback[],
  changed: readonly WorktreeHeadIdentity[]
): void {
  for (const queued of queuedUnverified) {
    queued.absorbedChanged ??= new Map()
    for (const identity of changed) {
      queued.absorbedChanged.set(identity.worktreePath, identity)
    }
  }
}

function withAbsorbedMoves(
  fallback: UnverifiedHeadFallback,
  changed: readonly WorktreeHeadIdentity[]
): readonly WorktreeHeadIdentity[] {
  if (!fallback.absorbedChanged || fallback.absorbedChanged.size === 0) {
    return changed
  }
  const merged = new Map(fallback.absorbedChanged)
  for (const identity of changed) {
    merged.set(identity.worktreePath, identity)
  }
  return [...merged.values()]
}

/** Tells each waiting caller whether its heads were published; `read` is null when nothing was proven. */
function settleUnverified(
  state: WorktreeHeadIdentityRefreshState,
  callbacks: readonly UnverifiedHeadFallback[],
  read: HeadIdentityPass | null,
  fullPass: boolean
): void {
  let relisted = false
  for (const fallback of callbacks) {
    // A headless entry or unborn primary checkout has no identity to publish.
    if (
      !read?.complete ||
      (fallback.primary && read.primaryHeadless) ||
      (fallback.anyEntry && state.evictedSinceRelist) ||
      [...fallback.entryKeys].some((key) => read.headlessEntryKeys.has(key))
    ) {
      fallback.run()
      relisted = true
    } else {
      const changed = withAbsorbedMoves(fallback, read.changed)
      fallback.onVerified?.(changed, freshIdentitiesFor(state, fallback, read.identities, fullPass))
    }
  }
  if (relisted) {
    state.evictedSinceRelist = false
  }
}

function resolveScope(
  state: WorktreeHeadIdentityRefreshState,
  scope: WorktreeHeadIdentityScope
): WorktreeHeadIdentityScope {
  if (scope.all || state.baseline === null) {
    return FULL_HEAD_IDENTITY_SCOPE
  }
  return Date.now() - state.lastFullReadAtMs >= HEAD_IDENTITY_FULL_REBASELINE_INTERVAL_MS
    ? FULL_HEAD_IDENTITY_SCOPE
    : scope
}

/** Publish actual head moves; structural callers rebaseline silently because their catalog refresh carries the heads.
 *  `onUnverified` runs when this request's pass fails or cannot prove every head was published. */
export async function refreshWorktreeHeadIdentities(
  host: HeadIdentityWatchHost,
  state: WorktreeHeadIdentityRefreshState,
  emit: boolean,
  scope: WorktreeHeadIdentityScope = FULL_HEAD_IDENTITY_SCOPE,
  onUnverified?: () => void,
  onVerified?: UnverifiedHeadFallback['onVerified']
): Promise<void> {
  if (host.disposed || !hasLiveFullWindowOrFallback(host.mainWindow)) {
    return
  }
  if (onUnverified) {
    state.queuedUnverified.push({
      entryKeys: scope.entryNames,
      primary: scope.primary || scope.all,
      anyEntry: scope.packedRefs === true,
      run: onUnverified,
      onVerified
    })
  }
  if (state.inFlight) {
    state.queuedScope = mergeHeadIdentityScopes(
      state.queuedScope ?? EMPTY_HEAD_IDENTITY_SCOPE,
      scope
    )
    state.queuedEmit ||= emit
    return
  }
  // Fold stranded queued scopes into the next live request after macOS window replacement.
  const requestedScope = state.queuedScope
    ? mergeHeadIdentityScopes(state.queuedScope, scope)
    : scope
  const requestedEmit = emit || state.queuedEmit
  const unverifiedCallbacks = state.queuedUnverified
  state.queuedScope = null
  state.queuedEmit = false
  state.queuedUnverified = []
  let read: HeadIdentityPass | null = null
  let evictedNow = false
  // Promote before skipping empty scope so structural-only churn cannot starve full rereads.
  const effectiveScope = resolveScope(state, requestedScope)
  // Empty scopes prove no head moved; promoted structural passes stay silent because catalog notification covers every repo.
  if (state.baseline !== null && isEmptyHeadIdentityScope(effectiveScope)) {
    return
  }
  state.inFlight = true
  try {
    const primaryCheckoutPath = primaryCheckoutPathOf(host)
    const cache = state.cache
    const { identities, complete, headlessEntryKeys, evictedEntryKeys } =
      await readGitCommonHeadIdentities(host.path, cache, effectiveScope, primaryCheckoutPath)
    if (cache !== state.cache) {
      return
    }
    evictedNow = evictedEntryKeys.size > 0
    if (host.disposed || !hasLiveFullWindowOrFallback(host.mainWindow)) {
      return
    }
    // Discarded or incomplete reads cannot establish a full freshness checkpoint.
    if (effectiveScope.all && complete) {
      state.lastFullReadAtMs = Date.now()
    }
    const baseline = state.baseline
    const nextBaseline = headBaselineAfter(baseline, identities, complete)
    // Silent head-moving passes accompany structural catalog notification, which publishes the authoritative heads;
    // an emitting request queued mid-pass would diff against this baseline, so publish its moves now.
    const changed =
      baseline && (requestedEmit || state.queuedEmit)
        ? identities.filter(
            (identity) => baseline.get(identity.worktreePath) !== headIdentitySignature(identity)
          )
        : []
    publishHeadMoves(host, changed)
    if (baseline === null) {
      // This first baseline absorbs moves queued mid-read, so their next pass cannot publish them either.
      unverifiedCallbacks.push(...state.queuedUnverified.splice(0))
    } else if (changed.length > 0 && state.queuedUnverified.length > 0) {
      carryMovesInto(state.queuedUnverified, changed)
    }
    // Commit baseline after notification so a partial send failure retries instead of burying the move.
    state.baseline = nextBaseline
    // Without a prior baseline nothing was diffed, so no move could have been published.
    const primaryHeadless =
      (basename(host.path) === '.git' || Boolean(primaryCheckoutPath)) &&
      state.cache.primary === null
    read =
      baseline === null
        ? null
        : { complete, headlessEntryKeys, evictedEntryKeys, primaryHeadless, changed, identities }
  } catch (error) {
    console.warn(`[worktree-base-watcher] head identity read failed for ${host.path}:`, error)
    // Failed reads invalidate partial memo state; force a full refresh next time.
    state.cache = createWorktreeHeadIdentityCache()
    state.lastFullReadAtMs = 0
    evictedNow = true
  } finally {
    state.inFlight = false
    // A silent pass's structural re-list settles earlier debt, but may predate what this pass itself dropped.
    state.evictedSinceRelist = (requestedEmit && state.evictedSinceRelist) || evictedNow
    if (!host.disposed && hasLiveFullWindowOrFallback(host.mainWindow)) {
      settleUnverified(state, unverifiedCallbacks, read, effectiveScope.all)
    }
    if (state.queuedScope && !host.disposed) {
      // Keep queued scope for a later live-window call if this rerun cannot proceed.
      void refreshWorktreeHeadIdentities(host, state, state.queuedEmit, state.queuedScope)
    } else if (effectiveScope.all) {
      // Do not rearm after a full pass, including failures that would otherwise spin on persistent filesystem errors.
      disposeWorktreeHeadIdentityRefreshState(state)
    } else {
      scheduleRebaseline(host, state)
    }
  }
}
