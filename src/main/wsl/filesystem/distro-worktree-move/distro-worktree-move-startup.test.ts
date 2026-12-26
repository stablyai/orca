// The profile is held in memory; the re-key, the journal and their order are real.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  repo,
  terminalTab,
  worktreeMeta
} from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { resolveWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-fence'
import type { SavedStateRekey } from '../saved-state-rekey'
import * as branchMove from './distro-worktree-move-git'
import {
  listDistroWorktreeMoves,
  writeDistroWorktreeMove,
  type DistroWorktreeMove
} from './distro-worktree-move-journal'
import { finishDistroWorktreeMoves } from './distro-worktree-move-startup'
import {
  listPendingDistroWorktreeWindowStores,
  recordDistroWorktreeWindowStore
} from './distro-worktree-move-window-stores'

const profile = vi.hoisted(() => {
  const held: { saved: unknown; failAfterCommit: boolean } = { saved: null, failAfterCommit: false }
  return held
})
vi.mock('../saved-state-rekey-commit', () => ({
  commitSavedStateRekey: (
    _deps: unknown,
    rekey: (saved: unknown) => SavedStateRekey,
    beforeCommit: (ids: ReadonlyMap<string, string>) => void
  ) => {
    const { state, worktreeIds } = rekey(profile.saved)
    beforeCommit(worktreeIds)
    profile.saved = state
    if (profile.failAfterCommit) {
      throw new Error('crash')
    }
  }
}))
vi.mock('./distro-worktree-move-git')
const recover = vi.mocked(branchMove.recoverBranchMove)

const OLD_SHARE = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\feat'
const TARGET = 'C:\\orca\\app\\feat'
const oldId = `r::${OLD_SHARE}`
const newId = `r::${TARGET}`
const innerId = `r::${OLD_SHARE}\\inner`
const move: DistroWorktreeMove = {
  version: 1,
  migrationId: 'm1',
  profileId: 'p1',
  distro: 'Ubuntu',
  repoId: 'r',
  repoPath: 'C:\\app',
  entry: 'C:\\app\\.git\\worktrees\\feat',
  oldPath: '/home/dev/feat',
  targetPath: TARGET,
  targetInDistro: '/mnt/c/orca/app/feat',
  stayed: [],
  onlyInOldFolder: { names: ['.env'], total: 1 },
  branch: 'refs/heads/feat',
  commit: 'a'.repeat(40),
  phase: 'checked-out',
  worktreeIds: [],
  rewrittenStores: [],
  createdAt: '2026-12-01T00:00:00.000Z'
}
const openFile = (worktreeId: string, filePath: string): PersistedOpenFile => ({
  filePath,
  relativePath: 'a.ts',
  worktreeId,
  language: 'typescript'
})

const before = (): PersistedState => {
  const state = getDefaultPersistedState('/home/me')
  return {
    ...state,
    repos: [repo('r', 'C:\\app')],
    worktreeMeta: { [oldId]: worktreeMeta('feat'), [innerId]: worktreeMeta('inner') },
    workspaceSession: {
      ...state.workspaceSession,
      tabsByWorktree: { [oldId]: [terminalTab('t', oldId, '/home/dev/feat/src', null)] },
      openFilesByWorktree: { [innerId]: [openFile(innerId, `${OLD_SHARE}\\inner\\a.ts`)] }
    }
  }
}
const saved = (): PersistedState => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `before` and the re-key write it.
  return profile.saved as PersistedState
}

let userDataPath: string
const STORES = ['terminal-history', 'shell-history', 'orchestration-history', 'chat-journal']
const WINDOW_STORES = ['quick-open-history', 'file-view-preferences', 'notebook-environments']
const nextStart = (runStore: (id: string, ids: ReadonlyMap<string, string>) => void = () => {}) =>
  finishDistroWorktreeMoves({
    userDataPath,
    profileUserDataPath: userDataPath,
    profileId: 'p1',
    git: vi.fn(),
    stores: STORES.map((id) => ({ id, run: (ids) => runStore(id, ids) }))
  })
const journal = () => listDistroWorktreeMoves(userDataPath)[0]
const isFenced = () => resolveWslMoveFence(userDataPath).fenced.repoIds.has('r')

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  userDataPath = mkdtempSync(join(tmpdir(), 'distro-move-startup-'))
  profile.saved = before()
  profile.failAfterCommit = false
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('lets saved state follow the branch, hides the old folder and frees the project', async () => {
  writeDistroWorktreeMove(userDataPath, move)
  expect(isFenced()).toBe(true)
  const ran: string[] = []
  await nextStart((id, ids) => ran.push(`${id} ${ids.get(oldId)}`))
  expect(ran).toEqual(STORES.map((id) => `${id} ${newId}`))
  const { workspaceSession, worktreeMeta: meta, repos } = saved()
  expect(workspaceSession.tabsByWorktree[newId]).toMatchObject([
    { startupCwd: '/mnt/c/orca/app/feat/src' }
  ])
  // Not in the journal's list: only Orca knew of the worktree inside.
  expect(Object.keys(meta).toSorted()).toEqual([newId, innerId].toSorted())
  expect(workspaceSession.openFilesByWorktree?.[innerId]?.[0]?.filePath).toBe(
    `${OLD_SHARE}\\inner\\a.ts`
  )
  expect(repos[0]?.forgottenWorktreePaths).toEqual([OLD_SHARE])
  expect(isFenced()).toBe(false)

  expect(listPendingDistroWorktreeWindowStores(userDataPath)).toMatchObject([
    {
      worktreeIds: [[oldId, newId]],
      storeIds: WINDOW_STORES,
      movedFolders: { moved: [{ from: '/home/dev/feat', to: TARGET }] }
    }
  ])
  for (const storeId of WINDOW_STORES) {
    expect(journal()?.migrationId).toBe('m1')
    recordDistroWorktreeWindowStore(userDataPath, { migrationId: 'm1', storeId })
  }
  expect(journal()).toBeUndefined()
})

it('leaves files of every checkout inside the old folder where they are', async () => {
  const inside = (name: string): string => `${OLD_SHARE}\\${name}`
  const state = before()
  state.repos = [
    {
      ...repo('r', 'C:\\app'),
      forgottenWorktreePaths: [inside('forgotten')],
      importedExternalWorktreePaths: [inside('imported')]
    },
    repo('other', inside('other repo'))
  ]
  state.workspaceSession.tabsByWorktree[`r::${inside('only tabs')}`] = []
  const stay = ['forgotten', 'imported', 'other repo', 'only tabs'].map(inside)
  state.workspaceSession.openFilesByWorktree = {
    [oldId]: [...stay, inside('src')].map((folder) => openFile(oldId, `${folder}\\a.ts`))
  }
  profile.saved = state
  writeDistroWorktreeMove(userDataPath, move)
  await nextStart()
  const files = saved().workspaceSession.openFilesByWorktree?.[newId]
  expect(files?.map(({ filePath }) => filePath)).toEqual([
    ...stay.map((folder) => `${folder}\\a.ts`),
    `${TARGET}\\src\\a.ts`
  ])
  // The window's own stores go by the same list.
  const [pending] = listPendingDistroWorktreeWindowStores(userDataPath)
  expect(pending?.movedFolders?.stayed).toEqual(
    expect.arrayContaining([
      '/home/dev/feat/inner',
      '/home/dev/feat/forgotten',
      '/home/dev/feat/imported',
      '/home/dev/feat/other repo',
      '/home/dev/feat/only tabs'
    ])
  )
})

it('shows the new folder also after a crash right behind the commit', async () => {
  writeDistroWorktreeMove(userDataPath, move)
  profile.failAfterCommit = true
  await nextStart()
  expect(journal()).toMatchObject({ phase: 'checked-out', worktreeIds: [[oldId, newId]] })
  profile.failAfterCommit = false
  const ran: (string | undefined)[] = []
  await nextStart((_id, ids) => ran.push(ids.get(oldId)))
  expect(ran).toEqual([newId, newId, newId, newId])
  expect(saved().repos[0]?.forgottenWorktreePaths).toEqual([OLD_SHARE])
})

it('goes on with the store that failed at the next start', async () => {
  writeDistroWorktreeMove(userDataPath, move)
  await nextStart((id) => {
    if (id === 'orchestration-history') {
      throw new Error('locked')
    }
  })
  expect(journal()?.rewrittenStores).toEqual(['terminal-history', 'shell-history'])
  const ran: string[] = []
  await nextStart((id) => ran.push(id))
  expect(ran).toEqual(['orchestration-history', 'chat-journal'])
})

it('settles Git first, and changes nothing saved when that can not be done', async () => {
  writeDistroWorktreeMove(userDataPath, { ...move, phase: 'prepared' })
  recover.mockRejectedValueOnce(new Error('drive missing'))
  const ran: string[] = []
  await nextStart((id) => ran.push(id))
  expect(ran).toEqual([])
  expect(saved()).toEqual(before())
  expect(isFenced()).toBe(true)
  recover.mockResolvedValue('finished')
  await nextStart()
  expect(Object.keys(saved().worktreeMeta)).toContain(newId)
})

it('leaves the move of another profile', async () => {
  writeDistroWorktreeMove(userDataPath, { ...move, profileId: 'p2' })
  await nextStart()
  expect(journal()?.phase).toBe('checked-out')
  expect(saved()).toEqual(before())
})

it('keeps both when the new folder got saved data of its own', async () => {
  const state = before()
  state.workspaceSession.tabsByWorktree[newId] = [terminalTab('own', newId, TARGET, null)]
  profile.saved = state
  writeDistroWorktreeMove(userDataPath, move)
  await nextStart()
  expect(saved()).toEqual(state)
  expect(journal()).toBeUndefined()
})
