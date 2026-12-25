import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { WslMoveCutoverPhase } from '../../shared/wsl-move/wsl-move-cutover'
import type { Repo } from '../../shared/repository/repo-types'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import {
  MOVED_REPO_PATH,
  seedRecordedWslMove
} from '../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo, terminalTab } from '../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { emptyDormantPayload } from '../persistence/migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import { createUncToLinuxPathRewriter } from '../persistence/moving-wsl-projects/manifest-scope/wsl-move-path-rewriter'
import { rewriteOrcadMigrationPayloadPaths } from '../persistence/migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { writeWslMoveCutover } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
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
    moved_drive_workspaces_with_tabs: '0',
    moved_chat_record: 'ok'
  })
})

it('counts each Windows-drive workspace a committed move sent under its Windows path', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wsl-usage-move-state-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const seed = (
    distro: string,
    phase: WslMoveCutoverPhase,
    paths: string[],
    { released = false, keysOf = (id: string) => [id] } = {}
  ) => {
    const repoId = `repo-${distro}`
    const ids = paths.map((path) => `${repoId}::${path}`)
    const { dormantState } = rewriteOrcadMigrationPayloadPaths(
      {
        repositories: [],
        projectGroups: [],
        folderWorkspaces: [],
        dormantState: {
          ...emptyDormantPayload(),
          workspaceSession: {
            ...getDefaultWorkspaceSession(),
            tabsByWorktree: Object.fromEntries(
              ids.flatMap((id, index) =>
                keysOf(id).map((key, form) => [
                  key,
                  [terminalTab(`tab-${index}-${form}`, id, null, null)]
                ])
              )
            )
          }
        }
      },
      createUncToLinuxPathRewriter(distro)
    )
    const cutover = wslMoveCutoverFixture(
      `move-${distro}`,
      phase,
      {},
      { repoIds: [repoId] },
      dormantState,
      distro
    )
    seedWslMoveCutover(dir, cutover)
    if (released) {
      writeWslMoveCutover(dir, {
        ...cutover,
        released: { repoIds: [repoId], folderWorkspaceIds: [] }
      })
    }
  }
  // Saved keys come in both forms; one workspace under both still counts once.
  seed(
    'Ubuntu',
    'retained',
    ['C:\\trees\\wt', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt', '/mnt/c/trees/carried'],
    { keysOf: (id) => [id, `worktree:${id}`] }
  )
  seed('Debian', 'quiesced', ['C:\\a', 'C:\\b', 'C:\\c', 'C:\\d'])
  seed('Arch', 'retained', ['C:\\a', 'C:\\b', 'C:\\c', 'C:\\d'], { released: true })
  const store = {
    getRepos: () => [],
    getFolderWorkspaces: () => [],
    getHostRepoCatalogSnapshots: () => ({})
  }

  const count = async () =>
    (await gatherWslUsageMoveState(store, dir, [])).moved_drive_workspaces_with_tabs
  expect(await count()).toBe('1')
  seed('Fedora', 'destination-committed', ['D:/b'], { keysOf: (id) => [`worktree:${id}`] })
  expect(await count()).toBe('2-5')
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
