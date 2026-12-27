/** The entries of the saved failures (wsl-host-setup-failures): which distros each one is about. */
import { isPlainRecord } from '#shared/validation/plain-record'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { isWslMappedDriveUnanswered } from '../filesystem/wsl-mapped-drive-last-known-read'
import { bridgeDistroOf, type WslBridgeOfflineRoot } from './wsl-bridge-offline'

const MOVE_KEY = /^(move|left|lost|open):/

/** Kept beside a distro's setup failure: a host that comes up settles only that one. */
export const moveKey = (distro: string): string => `move:${wslDistroHolderKey(distro)}`
export const lostKey = (distro: string): string => `lost:${wslDistroHolderKey(distro)}`
export const leftKey = (distro: string): string => `left:${wslDistroHolderKey(distro)}`
export const openWorkKey = (distro: string): string => `open:${wslDistroHolderKey(distro)}`
export const isMoveKey = (key: string): boolean => MOVE_KEY.test(key)
/** The saved moves as a whole, so every distro's. */
export const ALL_MOVES = 'moves'
/** These entries themselves couldn't be read: every distro not in its `known` may have failed. */
export const UNREADABLE = 'unreadable'

export const reasonsOf = (entry: unknown): unknown[] =>
  !isPlainRecord(entry) ? [] : Array.isArray(entry.reasons) ? entry.reasons : [entry.reason]

export const knownIn = (entry: unknown): unknown[] =>
  isPlainRecord(entry) && Array.isArray(entry.known) ? entry.known : []

/** The distros `keys` are about that have bridge projects. */
export function heldProjectDistros(
  entries: ReadonlyMap<string, unknown>,
  keys: readonly string[],
  projectRoots: () => readonly WslBridgeOfflineRoot[]
): ReadonlySet<string> {
  const about = new Set(keys.map((key) => key.replace(MOVE_KEY, '')))
  if (about.size === 0) {
    return about
  }
  const known = about.has(UNREADABLE) ? knownIn(entries.get(UNREADABLE)) : null
  try {
    const roots = projectRoots()
    // Its drive may lead into any of them.
    if (roots.some((root) => typeof root === 'string' && isWslMappedDriveUnanswered(root))) {
      return about
    }
    const distros = roots.flatMap((root) => {
      // No move takes a Windows drive or a drive project's worktree, whatever the host does.
      const bridge = typeof root === 'string' ? bridgeDistroOf(root) : null
      return bridge && !bridge.drive ? [wslDistroHolderKey(bridge.distro)] : []
    })
    return new Set(
      distros.filter(
        (distro) =>
          about.has(ALL_MOVES) || about.has(distro) || (known !== null && !known.includes(distro))
      )
    )
  } catch (error) {
    console.warn('[wsl-hosts] Could not read the projects of a failed WSL host:', error)
    return about
  }
}
