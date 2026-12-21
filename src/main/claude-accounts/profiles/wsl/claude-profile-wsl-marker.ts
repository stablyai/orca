import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import {
  CLAUDE_PROFILE_CLEANUP_VERSION,
  claudeProfileMarkerPath,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'

export type WslMarkerState = 'missing' | 'pending' | 'complete'
const MAX = 64 * 1024
const NOFOLLOW =
  constants.O_RDONLY | (process.platform === 'win32' ? 0 : (constants.O_NOFOLLOW ?? 0))

/** Bounded, no-symlink UNC marker check so completed launches skip helper staging. */
export async function readWslMarkerState(
  distro: string,
  profile: ClaudeProfileDescriptor
): Promise<WslMarkerState> {
  const unc = toWindowsWslPath(claudeProfileMarkerPath(profile), distro)
  const st = await lstat(unc).catch(() => null)
  if (!st) {
    return 'missing'
  }
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX) {
    return 'pending'
  }
  const read = async () => {
    const fh = await open(unc, NOFOLLOW)
    try {
      return (await readNodeFileHandleWithinLimit(fh, MAX, { regularFileOnly: true })).buffer
    } finally {
      await fh.close().catch(() => {})
    }
  }
  const buf = await Promise.race([
    read().catch(() => null),
    new Promise<null>((r) => setTimeout(r, 2_000, null).unref())
  ])
  try {
    const p: unknown = buf ? JSON.parse(buf.toString('utf8')) : null
    const v = typeof p === 'object' && p !== null ? Reflect.get(p, 'cleanupVersion') : undefined
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= CLAUDE_PROFILE_CLEANUP_VERSION
      ? 'complete'
      : 'pending'
  } catch {
    return 'pending'
  }
}
