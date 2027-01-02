import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  listWslDriveUncConversions,
  writeWslDriveUncConversion
} from '../wsl/filesystem/wsl-drive-unc-conversion-journal'
import { createBackendWslStartup } from './backend-wsl-startup'

let root: string
vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => root })
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate', () => ({ wslHostsGateOpen: () => true }))
vi.mock('../wsl/filesystem/saved-state-rekey-commit', () => ({ commitSavedStateRekey: () => {} }))

it('keeps a prepared conversion out from under live windows but resumes a failed first start', async () => {
  root = mkdtempSync(join(tmpdir(), 'backend-wsl-startup-'))
  try {
    writeWslDriveUncConversion(root, {
      version: 1,
      migrationId: 'conv-1',
      profileId: 'p1',
      distro: 'Ubuntu',
      repoIds: ['r1'],
      folderWorkspaceIds: [],
      rootPaths: [],
      phase: 'prepared',
      worktreeIds: [],
      rewrittenStores: [],
      createdAt: '1970-01-01T00:00:00.001Z',
      updatedAt: '1970-01-01T00:00:00.001Z'
    })
    const requests: string[] = []
    const start = (coreReadyAt?: number) =>
      createBackendWslStartup(
        { paths: { userData: root }, coreReadyAt },
        () => {},
        async () => undefined,
        (reason) => requests.push(reason)
      ).beforeDriveAnswers('p1')
    await start(2)
    expect(requests).toEqual([])
    expect(listWslDriveUncConversions(root)[0]?.phase).toBe('prepared')
    await start(0)
    expect(requests).toEqual(['wsl-drive-conversion'])
    expect(listWslDriveUncConversions(root)[0]?.phase).toBe('prepared')
    await start()
    expect(listWslDriveUncConversions(root)[0]?.phase).toBe('profile-rewritten')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
