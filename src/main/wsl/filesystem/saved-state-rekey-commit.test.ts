// A real profile database: a crash right after the commit must find the ids in the journal.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { getOrcaProfileDataFile } from '../../orca-profiles/profile-storage-paths'
import { readProfileProjectTransferState } from '../../orca-profiles/project-transfer/profile-project-domain-state'
import { worktreeMeta } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { commitSavedStateRekey } from './saved-state-rekey-commit'

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'rekey-commit-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const savedIds = (): string[] =>
  Object.keys(readProfileProjectTransferState('p1', folder).state.worktreeMeta)

// On macOS the plain Bun CLI loads Apple's SQLite, which can't reopen a closed WAL profile read-only.
it.skipIf(process.platform === 'darwin')(
  'hands over the ids while the profile still has the old ones',
  () => {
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
  }
)
