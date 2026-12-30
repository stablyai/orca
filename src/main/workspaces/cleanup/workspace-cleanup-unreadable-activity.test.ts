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

const disk = vi.hoisted((): { failing: RegExp | null; code: string } => ({
  failing: null,
  code: ''
}))

// Appended to the reflog: a line cut off by a crash, and two whose real date is ten minutes ago.
const LOG_ENDS = vi.hoisted((): Record<string, string> => {
  const by = (seconds: string) => `${'a'.repeat(40)} ${'b'.repeat(40)} T <t@example.com> ${seconds}`
  const recent = `${by('1999999400 +0000')}\tpromote`
  return {
    'cut-off': by('19999'),
    'quoted-entry': `${recent} ${by('1600000000 +0000')}\n`,
    'blank-end': `${recent}\n${'\n'.repeat(8192)}`
  }
})

// Only the activity scan's own reads fail; Git and the other safety checks still see the checkout.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  const failIfPlanted = async (path: unknown): Promise<void> => {
    const fromActivityScan = new Error('caller').stack?.includes('workspace-cleanup-activity')
    if (fromActivityScan && disk.failing?.test(String(path))) {
      const logEnd = LOG_ENDS[disk.code]
      if (logEnd) {
        await real.appendFile(String(path), logEnd)
        return
      }
      throw Object.assign(new Error(`${disk.code}: planted`), { code: disk.code })
    }
  }
  const readFile = async (...args: Parameters<typeof real.readFile>) => {
    await failIfPlanted(args[0])
    return real.readFile(...args)
  }
  const open = async (...args: Parameters<typeof real.open>) => {
    await failIfPlanted(args[0])
    return real.open(...args)
  }
  const mocked = { ...real, readFile, open }
  return { ...mocked, default: mocked }
})

installRealWorkerThreadChildProcesses()

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  disposeCleanupScenarios()
})

const DAY_MS = 24 * 60 * 60 * 1000

const GIT_POINTER = /[\\/]wt[\\/]\.git$/
const REFLOG = /[\\/]worktrees[\\/]wt[\\/]logs[\\/]HEAD$/

async function runHourlyCleanup(branch: string, failing: RegExp | null, code = '') {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  Object.assign(disk, { failing, code })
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
  return [outcome.outcome, outcome.keepCause, existsSync(worktreePath)]
}

it('never deletes a workspace unattended when its last use could not be read', async () => {
  const removed = ['removed', undefined, false]
  const kept = ['kept', 'git-unknown', true]
  const waiting = ['kept', 'waiting', true]
  expect(await runHourlyCleanup('idle/readable', null)).toEqual(removed)
  expect(await runHourlyCleanup('idle/pointer', GIT_POINTER, 'EIO')).toEqual(kept)
  expect(await runHourlyCleanup('idle/reflog', REFLOG, 'EMFILE')).toEqual(kept)
  expect(await runHourlyCleanup('used/cut-off', REFLOG, 'cut-off')).toEqual(kept)
  expect(await runHourlyCleanup('used/quoted-entry', REFLOG, 'quoted-entry')).toEqual(kept)
  expect(await runHourlyCleanup('used/blank-end', REFLOG, 'blank-end')).toEqual(waiting)
  // A WSL share can falsely say "not found"; Git still dates the last use, old or recent.
  expect(await runHourlyCleanup('idle/not-found', GIT_POINTER, 'ENOENT')).toEqual(removed)
  vi.stubEnv('GIT_COMMITTER_DATE', `${(NOW - 10 * 60 * 1000) / 1000} +0000`)
  expect(await runHourlyCleanup('used/not-found', GIT_POINTER, 'ENOENT')).toEqual(waiting)
})
