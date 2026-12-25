import { link, symlink } from 'node:fs/promises'
import { linkCodexRolloutUnlessHeld } from './codex-rollout-deletion-guard'

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Async form for background passes; `existing` means another writer created the target first. */
export async function linkCodexSessionFileAsync(
  sourcePath: string,
  targetPath: string,
  options: { hardlinkOnly: boolean }
): Promise<'linked' | 'existing' | 'skipped' | 'failed'> {
  const outcome = await linkCodexRolloutUnlessHeld(sourcePath, () =>
    linkOrSymlink(sourcePath, targetPath, options)
  )
  return outcome === 'held' ? 'failed' : outcome
}

async function linkOrSymlink(
  sourcePath: string,
  targetPath: string,
  options: { hardlinkOnly: boolean }
): Promise<'linked' | 'existing' | 'skipped' | 'failed'> {
  try {
    await link(sourcePath, targetPath)
    return 'linked'
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') {
      return 'existing'
    }
    // A source deleted since it was listed would leave a dangling symlink.
    if (code === 'ENOENT') {
      return 'failed'
    }
  }
  if (options.hardlinkOnly) {
    // A symlink would be ignored by resume and dangle once its account goes.
    return 'skipped'
  }
  try {
    await symlink(sourcePath, targetPath, process.platform === 'win32' ? 'file' : undefined)
    return 'linked'
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return 'existing'
    }
    console.warn('[codex-session-bridge] Failed to link Codex session:', sourcePath, error)
    return 'failed'
  }
}
