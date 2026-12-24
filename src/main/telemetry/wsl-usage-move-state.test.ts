import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import {
  MOVED_REPO_PATH,
  seedRecordedWslMove
} from '../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo } from '../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { gatherWslUsageMoveState } from './wsl-usage-move-state'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const retained = { migrationId: 'move-1', environmentId: 'wsl:Ubuntu' }

it('counts retained local rows by why they stay, and moves before and after commit', async () => {
  const { userDataPath, cleanup } = await seedRecordedWslMove()
  cleanups.push(cleanup)
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture('move-2', 'quiesced', {}, { repoIds: ['repo-2'] }, undefined, 'Debian')
  )
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture(
      'move-3',
      'client-rewritten',
      {},
      { repoIds: ['repo-3'] },
      undefined,
      'Arch'
    )
  )
  const repos: Repo[] = [
    { ...repo('repo-1', MOVED_REPO_PATH), orcadRetained: retained },
    // The host's own row of a moved project is no retained local row.
    {
      ...repo('repo-1', '/home/dev/repo-1'),
      executionHostId: 'runtime:wsl:Ubuntu',
      orcadRetained: retained
    }
  ]
  const store = {
    getRepos: () => repos,
    getFolderWorkspaces: () => [],
    getHostRepoCatalogSnapshots: () => ({})
  }

  expect(
    await gatherWslUsageMoveState(store, userDataPath, [], Date.parse('2026-12-01T00:00:00.000Z'))
  ).toEqual({
    moved_rows_retained: '1',
    // Past the grace, but the move recorded no distro GUID.
    moved_rows_retained_grace: '0',
    moved_rows_retained_folder: '0',
    moved_rows_retained_mapped_drive: '0',
    moved_rows_retained_no_guid: '1',
    moved_rows_retained_no_fresh_answer: '0',
    moved_rows_retained_other: '0',
    moved_rows_retained_eligible: '0',
    move_journal_readable: true,
    move_journals_precommit: '1',
    move_journals_committed_unretained: '1',
    moved_chat_record: 'ok'
  })
})

it('reads an absent moved-chat record as missing, not ok', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wsl-usage-move-state-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = {
    getRepos: () => [],
    getFolderWorkspaces: () => [],
    getHostRepoCatalogSnapshots: () => ({})
  }

  expect((await gatherWslUsageMoveState(store, dir, [])).moved_chat_record).toBe('missing')
})
