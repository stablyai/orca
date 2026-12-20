// Startup must not boot a stopped distro for skill recovery (E9), but the kept journal must still
// replay once that distro runs, touching nothing else: a live install's extraction is not orphaned.
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
    authorizeRoots(): void {}
    async remove(path: string): Promise<void> {
      removed.push(path)
    }
  }
}))

import { beginSkillExtractionRecovery } from './skill-extraction-recovery'
import { writeSkillDeleteJournal } from '../skill-delete/skill-delete-recovery'
import { recoverPendingSkillTransactions } from './skill-transaction-startup-recovery'

const platform = process.platform
let stateDirectory = ''

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  stateDirectory = await mkdtemp(join(tmpdir(), 'skill-recovery-wsl-'))
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  gate.running = false
  gate.deferred.length = 0
  removed.length = 0
  await rm(stateDirectory, { recursive: true, force: true })
})

/** A journal an earlier run left behind, which this process never began. */
async function orphanedExtractionJournal(): Promise<string> {
  const ownerToken = randomUUID()
  const destinationRoot = join(stateDirectory, 'skills')
  const extractionPath = join(destinationRoot, `.orca-skill-extract-${ownerToken}`)
  await mkdir(join(stateDirectory, 'extraction-journals'), { recursive: true })
  await writeFile(
    join(stateDirectory, 'extraction-journals', `${ownerToken}.json`),
    JSON.stringify({
      schemaVersion: 1,
      operation: 'extract',
      ownerToken,
      destinationRoot,
      extractionPath,
      wslDistro: 'Ubuntu'
    })
  )
  return extractionPath
}

it('replays only the journal it held back once its distro runs', async () => {
  const held = await orphanedExtractionJournal()
  await recoverPendingSkillTransactions(stateDirectory)
  expect(removed).toEqual([])

  // Written after startup's scan, so it is no journal this drain held back.
  await orphanedExtractionJournal()
  gate.running = true
  await Promise.all(gate.deferred.map((task) => task()))

  expect(removed).toEqual([held])
})

it("leaves a live install's extraction to that install", async () => {
  gate.running = true
  const live = await beginSkillExtractionRecovery(
    stateDirectory,
    join(stateDirectory, 'skills'),
    'Ubuntu'
  )

  await recoverPendingSkillTransactions(stateDirectory)

  expect(removed).not.toContain(live.extractionPath)
})

/** A delete a stopped distro's run left staged: replay removes its staged folder. */
async function stagedDeleteJournal(name: string): Promise<string> {
  const skillsRoot = join(stateDirectory, 'skills')
  const canonicalPath = join(skillsRoot, name)
  const stagedPath = join(skillsRoot, `.${name}.orca-skill-delete-kept`)
  await writeSkillDeleteJournal(stateDirectory, {
    schemaVersion: 1,
    operation: 'delete',
    phase: 'staged',
    canonicalPath,
    wslDistro: 'Ubuntu',
    allowedRoots: [skillsRoot],
    movedCount: 1,
    moves: [{ sourcePath: canonicalPath, stagedPath, kind: 'canonical' }]
  })
  return stagedPath
}

it('replays only the delete journal it held back once its distro runs', async () => {
  const held = await stagedDeleteJournal('held')
  await recoverPendingSkillTransactions(stateDirectory)
  expect(removed).toEqual([])

  // Written after startup's scan, so it is no transaction this drain held back.
  await stagedDeleteJournal('later')
  gate.running = true
  await Promise.all(gate.deferred.map((task) => task()))

  expect(removed).toEqual([held])
})
