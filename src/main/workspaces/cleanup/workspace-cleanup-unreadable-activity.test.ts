import { existsSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  disposeCleanupScenarios,
  NOW,
  runCleanupScenario
} from './workspace-cleanup-removal-scenario.test-fixture'

const disk = vi.hoisted(() => ({ gitPointerFails: false }))

// Only the activity scan's own read fails; Git and the other safety checks still see the checkout.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const readFile = async (...args: Parameters<typeof real.readFile>) => {
    const fromActivityScan = new Error('caller').stack?.includes('workspace-cleanup-activity')
    if (disk.gitPointerFails && fromActivityScan && /[\\/]wt[\\/]\.git$/.test(String(args[0]))) {
      throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
    }
    return real.readFile(...args)
  }
  const mocked = { ...real, readFile }
  return { ...mocked, default: mocked }
})

installRealWorkerThreadChildProcesses()

afterEach(() => {
  vi.restoreAllMocks()
  disposeCleanupScenarios()
})

const DAY_MS = 24 * 60 * 60 * 1000

async function runHourlyCleanup(branch: string, gitPointerFails: boolean) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  disk.gitPointerFails = gitPointerFails
  const { outcome, worktreePath } = await runCleanupScenario({
    branch,
    pr: null,
    lastActivityAt: NOW - 40 * DAY_MS,
    trigger: 'hourly',
    rules: {
      ...getDefaultWorkspaceCleanupRules(),
      botWorkspaces: { enabled: false },
      inactive: { enabled: true, afterDays: 30, action: 'delete' }
    }
  })
  return { outcome, checkoutExists: existsSync(worktreePath) }
}

it('never deletes a workspace unattended when its last use could not be read', async () => {
  expect(await runHourlyCleanup('idle/readable', false)).toMatchObject({
    outcome: { outcome: 'removed', reason: 'inactive' },
    checkoutExists: false
  })
  expect(await runHourlyCleanup('idle/unreadable', true)).toMatchObject({
    outcome: { outcome: 'kept', keepCause: 'git-unknown' },
    checkoutExists: true
  })
})
