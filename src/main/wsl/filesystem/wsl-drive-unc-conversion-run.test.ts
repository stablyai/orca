import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { startWslDriveUncConversion } from './wsl-drive-unc-conversion-run'

let dir = ''
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

it('refuses as retryable when the distro mounts could not be read, before pausing anything', async () => {
  dir = mkdtempSync(join(tmpdir(), 'wsl-drive-unc-run-'))
  const pause = vi.fn()
  const restart = vi.fn()
  const result = await startWslDriveUncConversion(
    {
      userDataPath: dir,
      profileId: 'p1',
      readDriveMounts: async () => null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal returns before any state field is read.
      readProfileState: async () => ({}) as PersistedState,
      runWindowsGit: async () => '',
      pause,
      restart,
      newMigrationId: () => 'm1',
      now: () => new Date(0)
    },
    { distro: 'Ubuntu', repoIds: ['r1'] }
  )
  expect(result).toEqual({ outcome: 'refused', blockers: [{ kind: 'drive-mounts-unreadable' }] })
  expect(pause).not.toHaveBeenCalled()
  expect(restart).not.toHaveBeenCalled()
})
