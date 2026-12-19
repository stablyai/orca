import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { repo } from '../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { gatherWslUsageMoveState } from './wsl-usage-move-state'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function profile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wsl-usage-move-state-'))
  dirs.push(dir)
  return dir
}

const retained = { migrationId: 'move-1', environmentId: 'wsl:Ubuntu' }
const rows = (...repos: Repo[]) => ({ getRepos: () => repos, getFolderWorkspaces: () => [] })

it('counts local retained rows and unfinished moves, and reads a missing record as missing', async () => {
  const dir = profile()
  seedWslMoveCutover(dir, wslMoveCutoverFixture('move-1', 'retained'))
  seedWslMoveCutover(
    dir,
    wslMoveCutoverFixture('move-2', 'quiesced', {}, { repoIds: ['repo-2'] }, undefined, 'Debian')
  )
  const store = rows(
    { ...repo('repo-1', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1'), orcadRetained: retained },
    // The host's own row of a moved project is no retained local row.
    {
      ...repo('repo-1', '/home/dev/repo-1'),
      executionHostId: 'runtime:wsl:Ubuntu',
      orcadRetained: retained
    },
    repo('repo-3', 'C:\\src\\repo-3')
  )

  expect(await gatherWslUsageMoveState(store, dir)).toEqual({
    moved_rows_retained: '1',
    move_journal_readable: true,
    move_journals_unfinished: '1',
    moved_chat_record: 'missing'
  })
})
