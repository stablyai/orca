// Startup must not boot a stopped distro for skill recovery (E9), but the kept journal must still
// replay once that distro runs, or its staged folders stay stranded.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../wsl/discovery/wsl-background-distro-gate'

const { gate, removed } = vi.hoisted(
  (): { gate: { running: boolean; deferred: (() => unknown)[] }; removed: string[] } => ({
    gate: { running: false, deferred: [] },
    removed: []
  })
)
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  isWslDistroRunningForBackgroundWork: async () => gate.running,
  deferUntilWslDistroRunning: (_distro: string, _key: string, task: () => unknown) => {
    gate.deferred.push(task)
    return () => {}
  }
}))
vi.mock('../filesystem/skill-wsl-install-filesystem', () => ({
  WslSkillInstallFilesystem: class {
    async remove(path: string): Promise<void> {
      removed.push(path)
    }
  }
}))

import { beginSkillExtractionRecovery } from './skill-extraction-recovery'
import { recoverPendingSkillTransactions } from './skill-transaction-startup-recovery'

const platform = process.platform
let stateDirectory = ''

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  gate.running = false
  gate.deferred.length = 0
  removed.length = 0
  await rm(stateDirectory, { recursive: true, force: true })
})

it('replays a journal kept for a stopped distro once that distro runs', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  stateDirectory = await mkdtemp(join(tmpdir(), 'skill-recovery-wsl-'))
  const journal = await beginSkillExtractionRecovery(
    stateDirectory,
    join(stateDirectory, 'skills'),
    'Ubuntu'
  )

  const report = await recoverPendingSkillTransactions(stateDirectory)
  expect(report.deferred).toBe(1)
  expect(removed).toEqual([])

  gate.running = true
  await Promise.all(gate.deferred.map((task) => task()))
  expect(removed).toEqual([journal.extractionPath])
})
