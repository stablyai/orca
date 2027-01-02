import { basename, dirname, join } from 'node:path'
import { codexHomeForArchivedDir } from '../../ai-vault/scanners/codex/session-scanner-codex-paths'
import type { SessionSearchDegradedRoot } from './session-search-degraded-roots'
import type { SessionSearchDirectoryReader } from './session-search-directory-listings'
import { isUnderScanRoot } from './session-search-scan-roots'
import {
  splitSyntheticSessionSource,
  type SessionSearchSyntheticSource
} from './session-search-synthetic-sources'
import type { SessionSearchIndexStore } from '../storage/session-search-store-types'

// Cached listings retire without awaiting; drain held removals so a huge sweep stays bounded.
export const REMOVALS_PER_FLUSH = 256

type SessionSearchRetirement = {
  retired: string[]
  /** Rows kept: this pass could prove the file neither present nor gone. */
  unverifiable: string[]
  /** Paths the per-pass cap left for next time. */
  unchecked: string[]
  /** Roots owning at least one unverifiable verdict, with the reason. */
  degradedRoots: SessionSearchDegradedRoot[]
}

type SessionSearchRetirementArgs = {
  store: Pick<SessionSearchIndexStore, 'removeFile' | 'flush'>
  /** Indexed paths absent from this pass’s discovery. */
  paths: readonly string[]
  /** Longest containing root bounds each path’s proof walk. */
  roots: readonly string[]
  /** Roots that listed transcripts on the previous pass and none on this one. */
  emptiedRoots?: ReadonlySet<string>
  /** Paths this pass discovered; a case-variant row whose stored spelling is among them is superseded. */
  discovered: ReadonlySet<string>
  /** Complete successful container enumerations; see session-search-synthetic-sources.ts. */
  enumeratedContainers?: ReadonlyMap<string, ReadonlySet<string>>
  listings: SessionSearchDirectoryReader
  /** Roots whose plain files retire even while on disk: Hermes' old session_*.json snapshots (its
   *  sessions are `<store>#<id>` references) and roots that alias another root, which owns the rows. */
  retiredFileRoots?: readonly string[]
  /** Bound directory work rather than rows so one unreadable directory cannot starve later rows. */
  directoryLimit?: number
  signal?: AbortSignal
}

type SessionSearchSourceVerdict =
  | { verdict: 'gone' }
  | { verdict: 'present' }
  | { verdict: 'unverifiable'; reason: string }

/** Retire only proven absence: unreadable roots keep their rows, as do missing ones unless a Codex home proves its archive gone. */
export async function retireDeletedSessionSearchSources(
  args: SessionSearchRetirementArgs
): Promise<SessionSearchRetirement> {
  const { store, paths, signal } = args
  const emptiedRoots = args.emptiedRoots ?? new Set<string>()
  const directoryLimit = args.directoryLimit ?? Number.POSITIVE_INFINITY
  // Count distinct directories, including any already cached by this pass.
  const asked = new Set<string>()
  const refreshNamesIn = args.listings.refreshNamesIn?.bind(args.listings)
  const listings: SessionSearchDirectoryReader = {
    namesIn: (directory, signal) => {
      asked.add(directory)
      return args.listings.namesIn(directory, signal)
    },
    caseVariantsIn: (directory, name) => args.listings.caseVariantsIn(directory, name),
    entryExists: (path, signal) => args.listings.entryExists(path, signal)
  }
  if (refreshNamesIn) {
    listings.refreshNamesIn = (directory, signal) => {
      asked.add(directory)
      return refreshNamesIn(directory, signal)
    }
  }
  const retirement: SessionSearchRetirement = {
    retired: [],
    unverifiable: [],
    unchecked: [],
    degradedRoots: []
  }
  const degraded = new Map<string, string>()
  const retire = async (path: string): Promise<void> => {
    store.removeFile(path)
    retirement.retired.push(path)
    if (retirement.retired.length % REMOVALS_PER_FLUSH === 0) {
      await store.flush?.()
    }
  }
  for (const [index, path] of paths.entries()) {
    if (signal?.aborted) {
      retirement.unchecked = paths.slice(index)
      break
    }
    // Synthetic paths name entries inside containers, not filesystem objects.
    const synthetic = splitSyntheticSessionSource(path)
    if (!synthetic && args.retiredFileRoots?.some((root) => isUnderScanRoot(path, root))) {
      await retire(path)
      continue
    }
    const filePath = synthetic?.container ?? path
    // After the budget, finish cached directories so row ordering cannot monopolize the next pass.
    if (asked.size >= directoryLimit && !asked.has(dirname(filePath))) {
      retirement.unchecked = paths.slice(index)
      break
    }
    const root = configuredRootFor(filePath, args.roots)
    const containerProof = await proveSource(filePath, root ?? dirname(filePath), {
      listings,
      emptiedRoots,
      discovered: args.discovered,
      // Containers keep exact-name proof: a case-renamed one is re-enumerated under its new spelling.
      matchCaseVariants: !synthetic,
      signal
    })
    const proof = synthetic
      ? proveSyntheticSource(synthetic, containerProof, args.enumeratedContainers)
      : containerProof
    if (proof.verdict === 'gone') {
      await retire(path)
      continue
    }
    if (proof.verdict === 'present') {
      continue
    }
    retirement.unverifiable.push(path)
    if (root !== null && !degraded.has(root)) {
      degraded.set(root, proof.reason)
    }
  }
  retirement.degradedRoots = [...degraded].map(([root, reason]) => ({ root, reason }))
  return retirement
}

/** Ascend through missing directories to the first listing verdict, up to the root (a Codex archive: up to its home). */
async function proveSource(
  path: string,
  root: string,
  context: {
    listings: SessionSearchDirectoryReader
    emptiedRoots: ReadonlySet<string>
    discovered: ReadonlySet<string>
    matchCaseVariants: boolean
    signal?: AbortSignal
  }
): Promise<SessionSearchSourceVerdict> {
  const fileDirectory = dirname(path)
  let directory = fileDirectory
  let child = basename(path)
  // Codex creates its archive folder on demand, so only the home can prove that folder is gone.
  const boundary = codexHomeForArchivedDir(root) ?? root
  while (directory === boundary || isUnderScanRoot(directory, boundary)) {
    let listing = await context.listings.namesIn(directory, context.signal)
    if (listing.listed && !listing.names.has(child) && context.listings.refreshNamesIn) {
      listing = (await context.listings.refreshNamesIn(directory, context.signal)) ?? listing
    }
    if (!listing.listed) {
      // Walk missing directories upward to seek a listing that proves which component disappeared.
      if (listing.missing) {
        const parent = dirname(directory)
        if (parent === directory) {
          break
        }
        child = basename(directory)
        directory = parent
        continue
      }
      return { verdict: 'unverifiable', reason: listing.message }
    }
    if (listing.names.has(child)) {
      return { verdict: 'present' }
    }
    // A home without `sessions` may be an unmounted drive's empty mount point.
    if (directory !== root && directory === boundary && !listing.names.has('sessions')) {
      break
    }
    // A listing spells names as stored. On a case-insensitive volume the indexed spelling of a
    // renamed-by-case file still opens; a case-sensitive folder (WSL, per-directory NTFS) refuses it.
    // Above the file's own folder `child` already failed to list, so its spelling cannot resolve.
    const variants =
      context.matchCaseVariants && directory === fileDirectory
        ? context.listings.caseVariantsIn(directory, child)
        : []
    // Skip the lookup when this pass discovered the stored spelling: this row is then the stale duplicate.
    if (
      variants.length > 0 &&
      !variants.some((name) => context.discovered.has(join(directory, name)))
    ) {
      const lookup = await context.listings.entryExists(join(directory, child), context.signal)
      if (lookup.found === null) {
        return { verdict: 'unverifiable', reason: lookup.message }
      }
      if (lookup.found) {
        return { verdict: 'present' }
      }
    }
    if (!isUnderScanRoot(directory, root) && context.emptiedRoots.has(root)) {
      // Give newly empty roots one pass of grace against transient swaps or mount changes.
      return {
        verdict: 'unverifiable',
        reason: 'Listed no transcripts where it listed some on the previous pass.'
      }
    }
    return { verdict: 'gone' }
  }
  return { verdict: 'unverifiable', reason: `${root} could not be listed.` }
}

/** A pass without an enumeration keeps entries of a present container; only a full one proves absence. */
function proveSyntheticSource(
  synthetic: SessionSearchSyntheticSource,
  containerProof: SessionSearchSourceVerdict,
  enumerated?: ReadonlyMap<string, ReadonlySet<string>>
): SessionSearchSourceVerdict {
  if (containerProof.verdict !== 'present' || !enumerated) {
    return containerProof
  }
  const ids = enumerated.get(synthetic.container)
  // Unknown foreign schemas can enumerate empty; require nonempty evidence unless Orca owns the schema.
  if (!ids || (ids.size === 0 && !synthetic.allowsEmptyEnumeration)) {
    return {
      verdict: 'unverifiable',
      reason: `${synthetic.container} was not enumerated in full this pass.`
    }
  }
  return ids.has(synthetic.id) ? { verdict: 'present' } : { verdict: 'gone' }
}

function configuredRootFor(path: string, roots: readonly string[]): string | null {
  let owner: string | null = null
  for (const root of roots) {
    if (isUnderScanRoot(path, root) && (owner === null || root.length > owner.length)) {
      owner = root
    }
  }
  return owner
}
