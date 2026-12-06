import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  startWorkspaceCleanupProfileStorage,
  workspaceCleanupProfileStorageStatus
} from './workspace-cleanup-profile-storage'

it('keeps one host-owned measurement across concurrent readers and reopens until explicitly refreshed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-profile-storage-job-'))
  try {
    const temporary = join(directory, 'chat-temporary')
    await mkdir(temporary)
    await writeFile(join(temporary, 'build-cache'), 'x'.repeat(16_384))
    const [first, joined] = await Promise.all([
      startWorkspaceCleanupProfileStorage(directory),
      startWorkspaceCleanupProfileStorage(join(directory, '.'))
    ])
    expect(joined.scanId).toBe(first.scanId)
    await vi.waitFor(async () => {
      expect((await workspaceCleanupProfileStorageStatus(directory)).running).toBe(false)
    })
    const complete = await workspaceCleanupProfileStorageStatus(directory)
    expect(complete.result?.entries.map((entry) => entry.name)).toEqual(['chat-temporary'])
    expect(complete.volume?.totalBytes).toBeGreaterThan(0)
    await writeFile(join(temporary, 'later-file'), 'not measured until refresh')
    const reopened = await workspaceCleanupProfileStorageStatus(directory)
    const reused = await startWorkspaceCleanupProfileStorage(directory)
    expect(reopened.result).toEqual(complete.result)
    expect(reused.scanId).toBe(first.scanId)
    const refreshed = await startWorkspaceCleanupProfileStorage(directory, true)
    expect(refreshed.scanId).not.toBe(first.scanId)
    await vi.waitFor(async () => {
      expect((await workspaceCleanupProfileStorageStatus(directory)).running).toBe(false)
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
