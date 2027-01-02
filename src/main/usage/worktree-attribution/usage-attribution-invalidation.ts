import { realpath } from 'node:fs/promises'
import type { UsageScanWorktreeRef } from '../provider-lifecycle/usage-provider-contract'
import {
  getUsageScanWorktreeFingerprint,
  parseWorktreeFingerprintRows
} from './usage-worktree-refs'
import type { UsageSourceCacheRef } from '../cache/usage-source-cache-file'
import { normalizeComparablePath, normalizeFsPath } from './usage-path-comparison'
import { createUsageWorktreeResolver } from './usage-worktree-resolver'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'

// A missing historical worktree cannot report its former junction target. Keep the last observed target for that same registration.
export function restoreMissingWorktreeTargets(
  worktrees: UsageScanWorktreeRef[] | undefined,
  ref: UsageSourceCacheRef,
  cachedFingerprint: string | null,
  options: { trackTargetReturns?: boolean } = {}
): string | null {
  if (
    ref.worktreeFingerprint === cachedFingerprint ||
    ref.worktreeFingerprint === null ||
    !worktrees?.some((row) => row.canonicalPath === null)
  ) {
    return ref.worktreeFingerprint
  }
  const previous = parseWorktreeFingerprintRows(cachedFingerprint)
  if (!previous) {
    return ref.worktreeFingerprint
  }
  const targets = new Map([...previous.values()].map((row) => [row.worktreeId, row]))
  const unavailable = new Set<string>()
  const stillUnavailable = new Set<string>()
  for (const row of worktrees) {
    const saved = targets.get(row.worktreeId)
    if (
      row.canonicalPath === null &&
      saved?.repoId === row.repoId &&
      saved.path === row.path &&
      saved.canonicalPath
    ) {
      row.canonicalPath = saved.canonicalPath
      if (options.trackTargetReturns) {
        unavailable.add(row.worktreeId)
        if (saved.targetUnavailable) {
          stillUnavailable.add(row.worktreeId)
        }
      }
    }
  }
  ref.worktreeFingerprint = getUsageScanWorktreeFingerprint(worktrees, unavailable)
  // Preserve historical ownership on loss, but invalidate fallback projections when a target returns.
  return stillUnavailable.size === unavailable.size
    ? ref.worktreeFingerprint
    : getUsageScanWorktreeFingerprint(worktrees, stillUnavailable)
}

function comparable(pathValue: string): string {
  return normalizeComparablePath(pathValue).replace(/\/+$/, '')
}

function contains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}/`)
}

// Same equivalences as attribution (macOS /private/tmp, Windows and WSL case), without touching disk.
function spelledForms(spellings: readonly string[]): string[] {
  const forms = new Set<string>()
  for (const spelling of spellings) {
    forms.add(comparable(spelling))
    forms.add(comparable(normalizeFsPath(spelling)))
    forms.add(comparable(canonicalWorktreePath(spelling)))
  }
  return [...forms]
}

const PROBE_TIMEOUT_MS = 2_000
// All probes share this budget so a slow mount cannot hold the scan worker past its no-progress deadline.
const PROBE_BUDGET_MS = 10_000

type ProbedPath = { attributed: string; forms: string[]; resolvesElsewhere: boolean }

/** Literal and resolved forms; a missing path keeps its literal forms, a path that never answers gives null. */
async function probePath(pathValue: string, deadline: number): Promise<ProbedPath | null> {
  const waitMs = Math.min(PROBE_TIMEOUT_MS, deadline - Date.now())
  if (waitMs <= 0) {
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs)
  })
  const canonical = (spelling: string) => comparable(canonicalWorktreePath(spelling))
  const resolved = realpath(pathValue).then(
    (real) => ({
      attributed: comparable(real),
      forms: spelledForms([pathValue, real]),
      resolvesElsewhere: canonical(real) !== canonical(pathValue)
    }),
    () => ({
      attributed: comparable(pathValue),
      forms: spelledForms([pathValue]),
      resolvesElsewhere: false
    })
  )
  try {
    return await Promise.race([resolved, timedOut])
  } finally {
    clearTimeout(timer)
  }
}

// Own data properties only: cached records are plain JSON, never getters or inherited fields.
function fieldOf(record: unknown, field: string): unknown {
  return typeof record === 'object' && record !== null
    ? Object.getOwnPropertyDescriptor(record, field)?.value
    : undefined
}

function stringField(record: unknown, field: string): string | undefined {
  const value = fieldOf(record, field)
  return typeof value === 'string' ? value : undefined
}

function arrayField(record: unknown, field: string): readonly unknown[] {
  const value = fieldOf(record, field)
  return Array.isArray(value) ? value : []
}

// Every provider projects locations as `worktree:<id>`, `cwd:<path>` or `unscoped`.
function collectAttributionKeys(source: unknown): { keys: Set<string>; worktreeIds: Set<string> } {
  const keys = new Set<string>()
  const worktreeIds = new Set<string>()
  const add = (key: string | undefined, worktreeId: string | undefined): void => {
    if (key !== undefined) {
      keys.add(key)
    }
    if (worktreeId !== undefined) {
      worktreeIds.add(worktreeId)
    }
  }
  for (const daily of arrayField(source, 'dailyAggregates')) {
    add(stringField(daily, 'projectKey'), stringField(daily, 'worktreeId'))
  }
  for (const session of arrayField(source, 'sessions')) {
    add(undefined, stringField(session, 'primaryWorktreeId'))
    for (const location of arrayField(session, 'locationBreakdown')) {
      add(stringField(location, 'locationKey'), stringField(location, 'worktreeId'))
    }
  }
  return { keys, worktreeIds }
}

// No real stat matches this, so every scanner re-reads the source from its first byte.
const REREAD_MTIME_MS = -1

/** Keeps the record, so ownership and deleted-owner checks still see it, but forces a full re-read. */
export function markForReread<T>(source: T): T {
  return typeof source === 'object' && source !== null
    ? { ...source, mtimeMs: REREAD_MTIME_MS, parseResumeState: null }
    : source
}

export function invalidateUsageSourceAttribution<T>(sources: readonly T[]): T[] {
  return sources.map((source) =>
    arrayField(source, 'sessions').length || arrayField(source, 'dailyAggregates').length
      ? markForReread(source)
      : source
  )
}

// A re-read owner can release turns a fork deferred to it; not every scanner reclaims those itself.
function markDeferredForReread<T>(retained: T[], sources: readonly T[]): T[] {
  const anyMarked = retained.some((source, index) => source !== sources[index])
  return anyMarked
    ? retained.map((source) =>
        fieldOf(source, 'hasDeferredClaims') === false ? source : markForReread(source)
      )
    : retained
}

type AttributionOptions = { attributionResolvesCwd?: boolean }

// Must match each provider's own attribution: a wider match would re-read the same source on every scan.
async function createCwdOwnershipCheck(
  worktrees: readonly UsageScanWorktreeRef[],
  options: AttributionOptions
): Promise<(cwd: string) => Promise<boolean>> {
  if (!options.attributionResolvesCwd) {
    const resolveWorktree = await createUsageWorktreeResolver(worktrees)
    return async (cwd) => resolveWorktree(cwd) !== null
  }
  const deadline = Date.now() + PROBE_BUDGET_MS
  const roots = await Promise.all(worktrees.map((worktree) => probePath(worktree.path, deadline)))
  return async (cwd) => {
    const probed = await probePath(cwd, deadline)
    return (
      probed !== null &&
      roots.some((root) => root !== null && contains(root.attributed, probed.attributed))
    )
  }
}

const NON_ASCII_POSIX_CWD_KEY = /^cwd:\/(?!\/).*[\u0080-\uffff]/s

/** Older macOS caches hold accented cwds under a decomposed key, or outside the worktree that owns them. */
async function markStaleUnicodeCwds<T>(
  sources: readonly T[],
  currentFingerprint: string | null,
  options: AttributionOptions
): Promise<T[]> {
  let ownership: ReturnType<typeof createCwdOwnershipCheck> | undefined
  const verdicts = new Map<string, Promise<boolean>>()
  const isStale = async (key: string): Promise<boolean> => {
    if (key !== key.normalize('NFC')) {
      return true
    }
    ownership ??= createCwdOwnershipCheck(
      [...(parseWorktreeFingerprintRows(currentFingerprint)?.values() ?? [])],
      options
    )
    return (await ownership)(key.slice('cwd:'.length))
  }
  const marked: T[] = []
  for (const source of sources) {
    let stale = false
    for (const key of collectAttributionKeys(source).keys) {
      if (!NON_ASCII_POSIX_CWD_KEY.test(key)) {
        continue
      }
      let verdict = verdicts.get(key)
      if (!verdict) {
        verdict = isStale(key)
        verdicts.set(key, verdict)
      }
      if (await verdict) {
        stale = true
        break
      }
    }
    marked.push(stale ? markForReread(source) : source)
  }
  return markDeferredForReread(marked, sources)
}

/**
 * A worktree add/remove/rename only moves usage located inside a changed worktree, so re-read just
 * those cached sources instead of every transcript. An unreadable cached fingerprint drops everything.
 */
export async function reattributeUsageSourcesForWorktrees<T>(
  cachedSources: readonly T[],
  cachedFingerprint: string | null,
  currentFingerprint: string | null,
  options: AttributionOptions = {}
): Promise<T[]> {
  const sources =
    process.platform === 'darwin'
      ? await markStaleUnicodeCwds(cachedSources, currentFingerprint, options)
      : cachedSources
  if (cachedFingerprint === currentFingerprint) {
    return [...sources]
  }
  const before = parseWorktreeFingerprintRows(cachedFingerprint)
  const after = parseWorktreeFingerprintRows(currentFingerprint)
  if (!before || !after) {
    return []
  }
  const changed = [
    ...[...before].filter(([row]) => !after.has(row)),
    ...[...after].filter(([row]) => !before.has(row))
  ].map(([, worktree]) => worktree)
  if (changed.length === 0) {
    return [...sources]
  }
  const deadline = Date.now() + PROBE_BUDGET_MS
  const probes = new Map<string, Promise<ProbedPath | null>>()
  const probe = (pathValue: string) => {
    let probed = probes.get(pathValue)
    if (!probed) {
      probed = probePath(pathValue, deadline)
      probes.set(pathValue, probed)
    }
    return probed
  }
  const worktreeForms = (worktree: UsageScanWorktreeRef) =>
    worktree.canonicalPath === undefined
      ? probe(worktree.path)
      : Promise.resolve({
          forms: spelledForms([worktree.path, worktree.canonicalPath ?? worktree.path]),
          resolvesElsewhere: false
        })
  // Legacy fingerprints lack targets, so recheck their unchanged aliases on a catalog change.
  const unchanged = [...after.values()].filter(
    (w) => w.canonicalPath === undefined && !changed.includes(w)
  )
  const unchangedProbes = await Promise.all(unchanged.map((w) => probe(w.path)))
  if (unchangedProbes.some((probed) => probed === null)) {
    return sources.map(markForReread)
  }
  const moved = unchanged.filter((_, index) => unchangedProbes[index]?.resolvesElsewhere)
  const changedProbes = await Promise.all(changed.map(worktreeForms))
  if (changedProbes.some((probed) => probed === null)) {
    // A changed worktree on an unresponsive mount: re-read everything, as a full rescan would.
    return sources.map(markForReread)
  }
  const changedIds = new Set([...changed, ...moved].map((worktree) => worktree.worktreeId))
  const changedPaths = [
    ...changedProbes,
    ...unchangedProbes.filter((p) => p?.resolvesElsewhere)
  ].flatMap((probed) => probed?.forms ?? [])
  // A nested worktree may lose its spelling under a moved alias even if its own target is unchanged.
  const changedAliases = changed.flatMap((w) =>
    w.canonicalPath != null &&
    canonicalWorktreePath(w.path) !== canonicalWorktreePath(w.canonicalPath)
      ? spelledForms([w.path, w.canonicalPath])
      : []
  )
  const rowsById = new Map<string, UsageScanWorktreeRef[]>()
  for (const worktree of [...before.values(), ...after.values()]) {
    rowsById.set(worktree.worktreeId, [...(rowsById.get(worktree.worktreeId) ?? []), worktree])
  }
  const worktreeVerdicts = new Map<string, boolean>()
  const worktreeAffected = async (worktreeId: string): Promise<boolean> => {
    let verdict = worktreeVerdicts.get(worktreeId)
    if (verdict === undefined) {
      // A new worktree nested inside an unchanged one takes over that subtree's usage.
      const parents = await Promise.all((rowsById.get(worktreeId) ?? []).map(worktreeForms))
      verdict =
        changedIds.has(worktreeId) ||
        parents.some(
          (probed) =>
            probed === null ||
            probed.forms.some(
              (parent) =>
                changedPaths.some((child) => contains(parent, child)) ||
                changedAliases.some((alias) => contains(alias, parent))
            )
        )
      worktreeVerdicts.set(worktreeId, verdict)
    }
    return verdict
  }
  // Probe a cwd only for providers whose attribution resolves it.
  const cwdVerdicts = new Map<string, Promise<boolean>>()
  const cwdAffected = (cwd: string): Promise<boolean> => {
    let verdict = cwdVerdicts.get(cwd)
    if (verdict === undefined) {
      const inside = (forms: readonly string[]) =>
        changedPaths.some((parent) => forms.some((child) => contains(parent, child)))
      const literal = inside(spelledForms([cwd]))
      verdict =
        literal || !options.attributionResolvesCwd
          ? Promise.resolve(literal)
          : probePath(cwd, deadline).then((probed) => probed === null || inside(probed.forms))
      cwdVerdicts.set(cwd, verdict)
    }
    return verdict
  }
  const keyAffected = async (key: string): Promise<boolean> => {
    if (key === 'unscoped') {
      return false
    }
    if (key.startsWith('worktree:')) {
      return worktreeAffected(key.slice('worktree:'.length))
    }
    if (key.startsWith('cwd:')) {
      return cwdAffected(key.slice('cwd:'.length))
    }
    return true
  }
  const retained: T[] = []
  for (const source of sources) {
    const { keys, worktreeIds } = collectAttributionKeys(source)
    let affected = false
    for (const worktreeId of worktreeIds) {
      if (affected) {
        break
      }
      affected = await worktreeAffected(worktreeId)
    }
    for (const key of keys) {
      if (affected) {
        break
      }
      affected = await keyAffected(key)
    }
    retained.push(affected ? markForReread(source) : source)
  }
  return markDeferredForReread(retained, sources)
}
