/** The entries of the saved failures (wsl-host-setup-failures): which distros each one is about. */
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  WSL_MOVE_PATH_CONFLICT_WITH_VALUES,
  WSL_MOVE_UNVERIFIABLE_REASON_VALUES,
  type WslBridgeHoldDetails
} from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import { isWslMappedDriveUnanswered } from '../../filesystem/wsl-mapped-drive-last-known-read'
import { bridgeDistroOf, type WslBridgeOfflineRoot } from '../wsl-bridge-offline'

const MOVE_KEY = /^(move|left|lost|open|user|check):/
const DRIVE_KEY = 'drive:'

/** Kept beside a distro's setup failure: a host that comes up settles only that one. */
export const moveKey = (distro: string): string => `move:${wslDistroHolderKey(distro)}`
export const lostKey = (distro: string): string => `lost:${wslDistroHolderKey(distro)}`
export const leftKey = (distro: string): string => `left:${wslDistroHolderKey(distro)}`
export const openWorkKey = (distro: string): string => `open:${wslDistroHolderKey(distro)}`
export const userMoveKey = (distro: string): string => `user:${wslDistroHolderKey(distro)}`
/** Apart from a move that ran and failed: only this one ends once a check passes. */
export const userCheckKey = (distro: string): string => `check:${wslDistroHolderKey(distro)}`
/** Holds only its own `paths`: no move takes a Windows drive's project. */
export const driveKey = (distro: string): string => `${DRIVE_KEY}${wslDistroHolderKey(distro)}`
export const isMoveKey = (key: string): boolean => MOVE_KEY.test(key)
/** The saved moves as a whole, so every distro's. */
export const ALL_MOVES = 'moves'
/** These entries themselves couldn't be read: every distro not in its `known` may have failed. */
export const UNREADABLE = 'unreadable'

export const reasonsOf = (entry: unknown): unknown[] =>
  !isPlainRecord(entry) ? [] : Array.isArray(entry.reasons) ? entry.reasons : [entry.reason]

/** Never saved: the next launch doesn't know of it. */
export type ThisRun = { thisRun?: true }
export const isThisRun = (entry: unknown): boolean => isPlainRecord(entry) && entry.thisRun === true

const listed = <T extends string>(values: readonly T[], saved: unknown): T[] =>
  Array.isArray(saved) ? values.filter((value) => saved.includes(value)) : []

/** The details all of `entries` have; only values this build knows. */
export function detailsOf(...entries: readonly unknown[]): WslBridgeHoldDetails {
  const saved = entries.flatMap((entry) =>
    isPlainRecord(entry) && isPlainRecord(entry.details) ? [entry.details] : []
  )
  const all = (key: keyof WslBridgeHoldDetails): unknown[] =>
    saved.flatMap((details) => details[key] ?? [])
  const unverifiable = listed(WSL_MOVE_UNVERIFIABLE_REASON_VALUES, all('unverifiable'))
  const conflictWith = listed(WSL_MOVE_PATH_CONFLICT_WITH_VALUES, all('conflictWith'))
  return {
    ...(unverifiable.length > 0 ? { unverifiable } : {}),
    ...(conflictWith.length > 0 ? { conflictWith } : {})
  }
}

/** As saved: none are left out. */
export function savedDetails(entry: unknown): { details?: WslBridgeHoldDetails } {
  const details = detailsOf(entry)
  return Object.keys(details).length > 0 ? { details } : {}
}

export const knownIn = (entry: unknown): unknown[] =>
  isPlainRecord(entry) && Array.isArray(entry.known) ? entry.known : []

export const pathsOf = (entry: unknown): string[] =>
  isPlainRecord(entry) && Array.isArray(entry.paths)
    ? entry.paths.filter((path) => typeof path === 'string')
    : []

/** The distros of `keys` with a refused drive project that is still here. */
function heldDriveDistros(
  entries: ReadonlyMap<string, unknown>,
  keys: readonly string[],
  roots: readonly WslBridgeOfflineRoot[]
): string[] {
  const here = new Set(
    roots.flatMap((root) =>
      typeof root === 'string' ? [normalizeRuntimePathForComparison(root)] : []
    )
  )
  return keys
    .filter((key) =>
      pathsOf(entries.get(key)).some((path) => here.has(normalizeRuntimePathForComparison(path)))
    )
    .map((key) => key.slice(DRIVE_KEY.length))
}

/** The distros `keys` are about that have bridge projects. */
export function heldProjectDistros(
  entries: ReadonlyMap<string, unknown>,
  keys: readonly string[],
  projectRoots: () => readonly WslBridgeOfflineRoot[]
): ReadonlySet<string> {
  if (keys.length === 0) {
    return new Set()
  }
  const driveKeys = keys.filter((key) => key.startsWith(DRIVE_KEY))
  const about = new Set(
    keys.filter((key) => !key.startsWith(DRIVE_KEY)).map((key) => key.replace(MOVE_KEY, ''))
  )
  const known = about.has(UNREADABLE) ? knownIn(entries.get(UNREADABLE)) : null
  try {
    const roots = projectRoots()
    const drives = heldDriveDistros(entries, driveKeys, roots)
    // Its drive may lead into any of them.
    if (roots.some((root) => typeof root === 'string' && isWslMappedDriveUnanswered(root))) {
      return new Set([...about, ...drives])
    }
    const distros = roots.flatMap((root) => {
      // No move takes a Windows drive or a drive project's worktree, whatever the host does.
      const bridge = typeof root === 'string' ? bridgeDistroOf(root) : null
      return bridge && !bridge.drive ? [wslDistroHolderKey(bridge.distro)] : []
    })
    return new Set([
      ...drives,
      ...distros.filter(
        (distro) =>
          about.has(ALL_MOVES) || about.has(distro) || (known !== null && !known.includes(distro))
      )
    ])
  } catch (error) {
    console.warn('[wsl-hosts] Could not read the projects of a failed WSL host:', error)
    return new Set([...about, ...driveKeys.map((key) => key.slice(DRIVE_KEY.length))])
  }
}
