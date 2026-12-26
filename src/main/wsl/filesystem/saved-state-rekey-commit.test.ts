// A real profile database: a crash right after the commit must find the ids in the journal.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../../orca-profiles/profile-storage-paths'
import { readProfileProjectTransferState } from '../../orca-profiles/project-transfer/profile-project-domain-state'
import {
  openWritableProfileStateDatabase,
  type OpenProfileStateDatabase
} from '../../persistence/profile-state/database/profile-state-database'
import { worktreeMeta } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { commitSavedStateRekey } from './saved-state-rekey-commit'

let folder: string
let openProfile: OpenProfileStateDatabase | undefined
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'rekey-commit-'))
})
afterEach(() => {
  openProfile?.db.close()
  openProfile = undefined
  rmSync(folder, { recursive: true, force: true })
})

function savedIds(): string[] {
  // Stays open: Bun on macOS loads Apple's SQLite, which can't open a closed WAL database read-only.
  openProfile ??= openWritableProfileStateDatabase(
    getOrcaProfileStateDatabaseFile('p1', folder),
    'p1'
  )
  return Object.keys(readProfileProjectTransferState('p1', folder).state.worktreeMeta)
}

it('hands over the ids while the profile still has the old ones', () => {
  const file = getOrcaProfileDataFile('p1', folder)
  mkdirSync(dirname(file), { recursive: true })
  const state = {
    ...getDefaultPersistedState('/home/me'),
    worktreeMeta: { old: worktreeMeta('a') }
  }
  writeFileSync(file, JSON.stringify(state))
  const journaled: unknown[] = []
  commitSavedStateRekey(
    { profileId: 'p1', profileUserDataPath: folder },
    (saved) => ({
      state: { ...saved, worktreeMeta: { new: worktreeMeta('a') } },
      worktreeIds: new Map([['old', 'new']])
    }),
    (ids) => journaled.push([[...ids], savedIds()])
  )
  expect(journaled).toEqual([[[['old', 'new']], ['old']]])
  expect(savedIds()).toEqual(['new'])
})
