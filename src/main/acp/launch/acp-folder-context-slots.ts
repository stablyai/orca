import { dirname, join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'

const folderContextSlots = new Map<string, Promise<void>>()

/** Slot keys are case- and normalization-folded on macOS, where the default APFS volume is
 *  both-insensitive but realpath preserves the input's form: case- or NFC/NFD-variant
 *  spellings of one folder must share a slot or their opens would not be serialized.
 *  Elsewhere realpath already returns on-disk form, so the key is used as-is. Residuals,
 *  both safe-direction: a case/normalization-sensitive volume may over-merge two distinct
 *  folders into one slot (over-serialization only), and code points whose full case fold
 *  differs from toLowerCase (e.g. U+0130) may under-merge exotic spellings. */
const slotKey = (target: string): string =>
  process.platform === 'darwin' ? target.normalize('NFD').toLowerCase() : target

/** Holds the slot for one folder-context file until the returned release runs. */
async function slotForTarget(target: string): Promise<() => void> {
  const key = slotKey(target)
  const previous = folderContextSlots.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => gate)
  folderContextSlots.set(key, tail)
  await previous
  return () => {
    release()
    if (folderContextSlots.get(key) === tail) {
      folderContextSlots.delete(key)
    }
  }
}

const depthOf = (dir: string): number => dir.split(/[\\/]/).filter(Boolean).length

// Byte-wise, not localeCompare: that returns 0 for canonically equivalent but distinct strings
// (NFC vs NFD), which would leave same-depth slots ordered by insertion order and allow ABBA.
const comparePaths = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The folders whose `path` file an agent may read at open, deepest first: `realCwd`'s
 *  ancestors up to the filesystem root plus any `extraDirs` (e.g. a resolved $VIBE_HOME).
 *  Deduped by slot key — on darwin two case-variant spellings of one folder fold to one slot,
 *  and acquiring it twice in one chain would wait on itself — and ordered deepest-first with
 *  a total-order tie-break on the slot key, a global lock order, so concurrent chains cannot
 *  deadlock. Returned dirs keep their original spelling for the file walk. */
export function folderChainDirs(realCwd: string, extraDirs: readonly string[] = []): string[] {
  const byKey = new Map<string, string>()
  for (let dir = realCwd; ; dir = dirname(dir)) {
    const key = slotKey(dir)
    if (!byKey.has(key)) {
      byKey.set(key, dir)
    }
    if (dirname(dir) === dir) {
      break
    }
  }
  for (const extra of extraDirs) {
    const key = slotKey(extra)
    if (!byKey.has(key)) {
      byKey.set(key, extra)
    }
  }
  return [...byKey.entries()]
    .sort(([aKey, a], [bKey, b]) => depthOf(b) - depthOf(a) || comparePaths(aKey, bKey))
    .map(([, dir]) => dir)
}

/** Serializes a folder-context file across every folder in `folderChainDirs`: holds the slot
 *  for `path` in each, acquired deepest first so concurrent chains cannot deadlock. The chain
 *  must reach the filesystem root — the agent reads AGENTS.md from any ancestor up to it, so
 *  the root slot is what keeps two opens in unrelated folders from overlapping; that global
 *  serialization is deliberate, and each open is bounded by ACP_SESSION_OPEN_TIMEOUT_MS, so a
 *  hung open delays others by at most that bound. `realCwd` and `extraDirs` must already be
 *  realpath-resolved: ancestors of a resolved path are canonical. Release runs the releases
 *  in reverse. On `signal` abort the slots taken so far are released and the error is thrown. */
export async function acquireFolderContextSlotChainResolved(
  realCwd: string,
  path: string,
  signal?: AbortSignal,
  extraDirs: readonly string[] = []
): Promise<() => void> {
  const releases: (() => void)[] = []
  const releaseAll = (): void => {
    for (const release of releases.toReversed()) {
      release()
    }
  }
  for (const dir of folderChainDirs(realCwd, extraDirs)) {
    if (signal?.aborted) {
      releaseAll()
      throwIfSignalAborted(signal)
    }
    const slot = slotForTarget(join(dir, path))
    try {
      releases.push(await waitForPromiseWithSignal(slot, signal))
    } catch (error) {
      // The abandoned slot may still resolve once its holder releases; release it then, or
      // its gate never settles and the map entry would wedge every later acquire.
      void slot.then(
        (release) => release(),
        () => undefined
      )
      releaseAll()
      throw error
    }
  }
  return releaseAll
}
