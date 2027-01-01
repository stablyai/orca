import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'

const ANTIGRAVITY_INACTIVE_USAGE_DIR = 'antigravity-usage'

export const activeInactiveAntigravityHomeNames = new Set<string>()

export const inactiveAntigravityUsageRootPath = (dir?: string): string =>
  dir ?? join(getAppEnvironment().getPath('userData'), ANTIGRAVITY_INACTIVE_USAGE_DIR)

/** Removes any private homes left behind by an interrupted process before starting a new pass. */
export async function sweepStaleInactiveAntigravityHomes(usageRootDir?: string): Promise<void> {
  const root = inactiveAntigravityUsageRootPath(usageRootDir)
  const entries = await readdir(root).catch(() => [])
  await Promise.all(
    entries
      .filter((n) => !activeInactiveAntigravityHomeNames.has(n))
      .map((n) => rm(join(root, n), { recursive: true, force: true }).catch(() => {}))
  )
}
