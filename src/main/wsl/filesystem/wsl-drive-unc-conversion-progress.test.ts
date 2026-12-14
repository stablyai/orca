import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runWslDriveUncConversionsAtStartup } from './wsl-drive-unc-conversion-startup'
import { writeWslDriveUncConversion } from './wsl-drive-unc-conversion-journal'

// A supervised backend core kills a startup that reports no progress for 30 s; a conversion
// reports each store it starts, so only one store that runs past that can trip it.
let userDataPath = ''

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-drive-unc-progress-'))
  writeWslDriveUncConversion(userDataPath, {
    version: 1,
    migrationId: 'conv-1',
    profileId: 'p1',
    distro: 'Ubuntu',
    repoIds: [],
    folderWorkspaceIds: [],
    rootPaths: [],
    phase: 'profile-rewritten',
    worktreeIds: [],
    rewrittenStores: ['done-earlier'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  })
})

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true })
})

it('reports progress before each store it still has to run', async () => {
  const events: string[] = []
  const store = (id: string) => ({
    id,
    run: () => {
      events.push(`run:${id}`)
    }
  })
  await runWslDriveUncConversionsAtStartup({
    userDataPath,
    profileUserDataPath: userDataPath,
    profileId: 'p1',
    stores: [store('done-earlier'), store('history'), store('orchestration')],
    onProgress: () => events.push('progress')
  })
  expect(events).toEqual(['progress', 'run:history', 'progress', 'run:orchestration'])
})
