import { app } from 'electron'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getOrcaProfileBrowserPartitionSegment } from '../../../../shared/orca-profiles/orca-profiles'

/** Keep unfiltered snapshots on the publication volume, isolated from live jars and other profiles. */
export async function withCookieReplayScratch(
  activeOrcaProfileId: string,
  replay?: (tempRoot: string) => void
): Promise<void> {
  const tempRoot = join(
    app.getPath('userData'),
    'Partitions',
    `.orca-cookie-replay-${getOrcaProfileBrowserPartitionSegment(activeOrcaProfileId)}`
  )
  const cleanup = () =>
    rm(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  try {
    // A crash or a busy handle may have left the database and its sidecars after the last run.
    await cleanup()
    if (replay) {
      await mkdir(tempRoot, { recursive: true, mode: 0o700 })
      try {
        replay(tempRoot)
      } finally {
        await cleanup()
      }
    }
  } catch (error) {
    console.warn('[browser-session] Cookie replay scratch cleanup or preparation failed', error)
  }
}
