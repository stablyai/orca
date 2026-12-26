import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  MOVED_REPO_PATH,
  seedRecordedWslMove
} from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { markWslMovedChatRecordUnreadable } from '../desktop-state/wsl-moved-chat-record-lookup'
import {
  planWslMovedRowPurge,
  removeWslMovedRows,
  type WslMovedRowPurgeInput
} from './wsl-move-moved-row-purge'

const RETAINED_AT = Date.parse('2026-10-13T00:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  vi.restoreAllMocks()
})

const localRow: Repo = {
  ...repo('repo-1', MOVED_REPO_PATH),
  orcadRetained: { migrationId: 'move-1', environmentId: 'wsl:Ubuntu' }
}
// The host's own row of the same project, as a paired catalog saves it.
const hostRow: Repo = {
  ...repo('repo-1', '/home/dev/repo-1'),
  executionHostId: 'runtime:wsl:Ubuntu'
}

const GUID = '0f0e0d0c-0b0a-0908-0706-050403020100'
const answered = (distroId: string, at = RETAINED_AT + DAY_MS) => ({
  runtimeId: 'orcad-1',
  distroId,
  at: new Date(at).toISOString()
})
const host = (repos: Repo[], stamp = answered(GUID)) => ({
  environmentId: 'wsl:Ubuntu',
  distro: 'Ubuntu',
  distroId: GUID,
  snapshot: { repos, reposAnswered: stamp }
})

async function input(
  overrides: Partial<WslMovedRowPurgeInput> = {}
): Promise<WslMovedRowPurgeInput> {
  cleanups.push((await seedRecordedWslMove()).cleanup)
  return {
    cutovers: [wslMoveCutoverFixture('move-1', 'retained')],
    repos: [localRow, hostRow],
    folderWorkspaces: [],
    hosts: [host([repo('repo-1', '/home/dev/repo-1/')])],
    unsettledDistroKeys: new Set(),
    acceptedDistroGuids: new Map([['move-1', GUID]]),
    now: RETAINED_AT + 15 * DAY_MS,
    ...overrides
  }
}

it('purges a retained row its host lists after the grace, and only the local row', async () => {
  const plan = await input()
  const refs = planWslMovedRowPurge(plan)
  const state = {
    repos: [...plan.repos],
    folderWorkspaces: [],
    projects: [],
    projectHostSetups: []
  }
  const saved: string[][] = []

  expect(refs).toEqual([{ kind: 'repo', id: 'repo-1' }])
  expect(removeWslMovedRows(state, refs, (domains) => saved.push(domains))).toBe(1)
  expect(state.repos).toEqual([hostRow])
  expect(saved).toEqual([['repos', 'folderWorkspaces', 'projects', 'projectHostSetups']])
})

it('keeps a row only the journal calls moved, when its host lists no such project', async () => {
  const other = repo('repo-1', '/home/dev/elsewhere')

  expect(planWslMovedRowPurge(await input({ hosts: [] }))).toEqual([])
  expect(planWslMovedRowPurge(await input({ hosts: [host([other])] }))).toEqual([])
})

it("keeps a row while its host's listing is another distro's, or older than the move", async () => {
  const listed = [repo('repo-1', '/home/dev/repo-1')]
  const otherGuid = answered('1f0e0d0c-0b0a-0908-0706-050403020100')
  const beforeMove = answered(GUID, RETAINED_AT - DAY_MS)

  expect(planWslMovedRowPurge(await input({ hosts: [host(listed, otherGuid)] }))).toEqual([])
  expect(planWslMovedRowPurge(await input({ hosts: [host(listed, beforeMove)] }))).toEqual([])
})

it('keeps a row inside the grace, and while a replaced distro waits for its re-take', async () => {
  expect(planWslMovedRowPurge(await input({ now: RETAINED_AT + 13 * DAY_MS }))).toEqual([])
  expect(
    planWslMovedRowPurge(await input({ unsettledDistroKeys: new Set(['local-wsl:ubuntu']) }))
  ).toEqual([])
})

it('keeps every row while the moved-chat record is unreadable', async () => {
  const plan = await input()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  markWslMovedChatRecordUnreadable()

  expect(planWslMovedRowPurge(plan)).toEqual([])
})

it('keeps a row while a workspace of its move stayed here', async () => {
  const stayed = { unmovedWorktreePaths: ['Z:\\trees\\wt'] }
  const cutovers = [wslMoveCutoverFixture('move-1', 'retained', stayed)]
  expect(planWslMovedRowPurge(await input({ cutovers }))).toEqual([])
})
