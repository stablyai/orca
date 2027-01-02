import type { FileWithMtime } from '../session-scanner-types'
import type { DirectoryIdentity } from './session-file-observation'

export type SessionDiscoveredFile = {
  file: Omit<FileWithMtime, 'modifiedAt'>
  sidecarPath?: string
}

export const LAYOUT_STAT_UNKNOWN = 0
export const LAYOUT_STAT_QUIET = 1
export const LAYOUT_STAT_RESTAT = 2
// Flat [mtimeMs, sizeBytes, dev, ino, nlink] tuple per entry, allocated lazily on first quiet file.
const LAYOUT_STAT_FIELDS = 5
export const LAYOUT_INDEX_MAP_THRESHOLD = 8

export type CachedDirectoryLayout = DirectoryIdentity & {
  readonly key: string
  readonly observedAt: number
  readonly names: readonly string[]
  readonly kinds: Uint8Array
  layoutOnly: boolean
  statFlags?: Uint8Array
  stats?: Float64Array
}

export function buildLayoutNameIndex(names: readonly string[]): Map<string, number> {
  const index = new Map<string, number>()
  for (let i = 0; i < names.length; i += 1) {
    index.set(names[i]!, i)
  }
  return index
}

export function writeLayoutStat(
  layout: CachedDirectoryLayout,
  index: number,
  observation: SessionDiscoveredFile | null,
  quietBeforeMs: number
): void {
  layout.statFlags ??= new Uint8Array(layout.names.length)
  if (!canCacheLayoutObservation(observation, quietBeforeMs)) {
    layout.statFlags[index] = LAYOUT_STAT_RESTAT
    return
  }
  layout.stats ??= new Float64Array(layout.names.length * LAYOUT_STAT_FIELDS)
  const { file } = observation
  const at = index * LAYOUT_STAT_FIELDS
  layout.stats[at] = file.mtimeMs
  layout.stats[at + 1] = file.sizeBytes!
  layout.stats[at + 2] = file.dev!
  layout.stats[at + 3] = file.ino!
  layout.stats[at + 4] =
    typeof file.nlink === 'number' && Number.isFinite(file.nlink) ? file.nlink : Number.NaN
  layout.statFlags[index] = LAYOUT_STAT_QUIET
}

export function readLayoutStat(
  layout: CachedDirectoryLayout,
  index: number,
  path: string,
  quietBeforeMs: number,
  allowDev0: boolean
): SessionDiscoveredFile | undefined {
  const stats = layout.stats
  if (!stats) {
    return undefined
  }
  const at = index * LAYOUT_STAT_FIELDS
  const mtimeMs = stats[at]!
  if (!(mtimeMs < quietBeforeMs)) {
    return undefined
  }
  const dev = stats[at + 2]!
  const ino = stats[at + 3]!
  if (dev === 0 && (!allowDev0 || ino === 0)) {
    return undefined
  }
  const nlink = stats[at + 4]!
  return {
    file: {
      path,
      mtimeMs,
      sizeBytes: stats[at + 1]!,
      sidecar: 'none',
      dev,
      ino,
      ...(dev !== 0 && !Number.isNaN(nlink) ? { nlink } : {})
    }
  }
}

function canCacheLayoutObservation(
  observation: SessionDiscoveredFile | null,
  quietBeforeMs: number
): observation is SessionDiscoveredFile {
  if (!observation || observation.sidecarPath !== undefined) {
    return false
  }
  const { file } = observation
  return (
    file.sidecar === 'none' &&
    file.aliasMtimeMs === undefined &&
    file.revision === undefined &&
    Number.isFinite(file.mtimeMs) &&
    file.mtimeMs < quietBeforeMs &&
    typeof file.sizeBytes === 'number' &&
    Number.isFinite(file.sizeBytes) &&
    file.sizeBytes >= 0 &&
    typeof file.dev === 'number' &&
    Number.isFinite(file.dev) &&
    typeof file.ino === 'number' &&
    Number.isFinite(file.ino)
  )
}
