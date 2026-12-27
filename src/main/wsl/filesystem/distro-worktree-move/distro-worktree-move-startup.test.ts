// The profile is held in memory; the re-key, the journal and their order are real.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { Project } from '#shared/project/project-types'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import {
  repo,
  terminalTab,
  worktreeMeta
} from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { resolveWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-fence'
import {
  isWslMoveCwdFenced,
  loadWslMoveFence
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { SavedStateRekey } from '../saved-state-rekey'
import * as branchMove from './distro-worktree-move-git'
import {
  listDistroWorktreeMoves,
  mayHaveDistroWorktreeMoves,
  writeDistroWorktreeMove,
  type DistroWorktreeMove
} from './distro-worktree-move-journal'
import {
  dismissDistroWorktreeMoveNotice,
  listDistroWorktreeMoveNotices
} from './distro-worktree-move-notices'
import type * as renames from '#shared/file-write/windows-retry-file-operations'
import { shouldShowWorktree } from '#shared/worktree/visibility/worktree-visibility-resolution'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { HistoryManager } from '../../../daemon/history/storage/history-manager'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import {
  encodeLogBatch,
  encodeLogHeader
} from '../../../daemon/history/storage/terminal-history-log'
import { updateTerminalHistoryProbedCwd } from '../../../daemon/history/storage/terminal-history-metadata'
import { wslDriveUncConversionStores } from '../wsl-drive-unc-conversion-stores'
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
const lockedRenames = vi.hoisted(() => new Set<string>())
vi.mock('#shared/file-write/windows-retry-file-operations', async (importOriginal) => {
  const real = await importOriginal<typeof renames>()
  return {
    ...real,
    renameFileWithWindowsRetryAsync: async (
      ...args: Parameters<typeof real.renameFileWithWindowsRetryAsync>
    ) => {
      if (args.slice(0, 2).some((path) => lockedRenames.has(String(path)))) {
        throw new Error('EPERM')
      }
      return real.renameFileWithWindowsRetryAsync(...args)
    }
  }
})
const isMoved = vi.mocked(branchMove.isBranchMoved)
const putBack = vi.mocked(branchMove.putBranchBack)

const DEV_SHARE = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const OLD_SHARE = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\feat'
const TARGET = 'C:\\orca\\app\\feat'
const oldId = `r::${OLD_SHARE}`
const newId = `r::${TARGET}`
const innerId = `r::${OLD_SHARE}\\inner`
const move: DistroWorktreeMove = {
  version: 1,
  migrationId: 'm1',
  profileId: 'p1',
  projectId: 'p',
  distro: 'Ubuntu',
  worktrees: [
    {
      repoIds: ['r'],
      repoPath: 'C:\\app',
      entry: 'C:\\app\\.git\\worktrees\\feat',
      oldPath: '/home/dev/feat',
      targetPath: TARGET,
      targetInDistro: '/mnt/c/orca/app/feat',
      onlyInOldFolder: { names: ['.env'], total: 1 },
      branch: 'refs/heads/feat',
      commit: 'a'.repeat(40)
    }
  ],
  stayed: [],
  phase: 'checked-out',
  worktreeIds: [],
  rewrittenStores: [],
  createdAt: '2026-12-01T00:00:00.000Z'
}
const project: Project = {
  id: 'p',
  displayName: 'app',
  badgeColor: 'blue',
  sourceRepoIds: ['r'],
  localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' },
  createdAt: 0,
  updatedAt: 0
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
    projects: [project],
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
const gitOfProject = () => {
  const preference = saved().projects[0]?.localWindowsRuntimePreference
  return preference?.kind === 'wsl' ? (preference.git ?? 'wsl') : preference
}
const isFenced = () => resolveWslMoveFence(userDataPath).fenced.repoIds.has('r')

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  userDataPath = mkdtempSync(join(tmpdir(), 'distro-move-startup-'))
  profile.saved = before()
  profile.failAfterCommit = false
})
afterEach(() => {
  vi.restoreAllMocks()
  lockedRenames.clear()
  rmSync(userDataPath, { recursive: true, force: true })
})

// Before the project is on Git for Windows, only WSL Git could still read them.
it('switches the worktrees on the drive only once the project is on Git for Windows', async () => {
  const record = 'C:\\app\\.git\\worktrees\\drive\\gitdir'
  const gitFile = 'C:\\ws\\drive\\.git'
  const links = {
    record: { file: record, from: '/mnt/c/ws/drive/.git', to: 'C:/ws/drive/.git' },
    worktree: {
      file: gitFile,
      from: '/mnt/c/app/.git/worktrees/drive',
      to: '../../app/.git/worktrees/drive'
    }
  }
  const files = new Map([
    [record, `${links.record.from}\n`],
    [gitFile, `gitdir: ${links.worktree.from}\n`]
  ])
  const original = new Map(files)
  const start = () =>
    finishDistroWorktreeMoves({
      userDataPath,
      profileUserDataPath: userDataPath,
      profileId: 'p1',
      git: vi.fn(),
      stores: [],
      worktreeLinkIo: {
        read: async (file) => files.get(file) ?? '',
        write: async (file, text) => void files.set(file, text),
        driveRootExists: async () => true
      }
    })
  writeDistroWorktreeMove(userDataPath, { ...move, phase: 'prepared', driveLinks: [links] })
  isMoved.mockResolvedValue(false)
  putBack.mockResolvedValue('put-back')
  await start()
  expect(files).toEqual(original)

  writeDistroWorktreeMove(userDataPath, { ...move, driveLinks: [links] })
  profile.failAfterCommit = true
  await start()
  expect(files).toEqual(original)
  profile.failAfterCommit = false
  await start()
  expect(gitOfProject()).toBe('windows-host')
  expect([...files.values()]).toEqual([
    'C:/ws/drive/.git\n',
    'gitdir: ../../app/.git/worktrees/drive\n'
  ])
})

it('lets saved state follow the branch, hides the old folder and frees the project', async () => {
  writeDistroWorktreeMove(userDataPath, move)
  expect(isFenced()).toBe(true)
  const ran: string[] = []
  await nextStart((id, ids) => ran.push(`${id} ${ids.get(oldId)}`))
  expect(ran).toEqual(STORES.map((id) => `${id} ${newId}`))
  // Else the user could not remove the new worktree later.
  expect(branchMove.unlockTarget).toHaveBeenCalledWith(
    expect.objectContaining({ targetPath: TARGET, migrationId: 'm1' })
  )
  const { workspaceSession, worktreeMeta: meta, repos } = saved()
  expect(workspaceSession.tabsByWorktree[newId]).toMatchObject([
    { startupCwd: '/mnt/c/orca/app/feat/src' }
  ])
  // Not in the journal's list: only Orca knew of the worktree inside.
  expect(Object.keys(meta).toSorted()).toEqual([newId, innerId].toSorted())
  expect(workspaceSession.openFilesByWorktree?.[innerId]?.[0]?.filePath).toBe(
    `${OLD_SHARE}\\inner\\a.ts`
  )
  expect(repos[0]?.forgottenWorktreePaths).toEqual([OLD_SHARE, '/home/dev/feat'])
  expect(gitOfProject()).toBe('windows-host')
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
  // Kept: the repo still records the old folder.
  expect(journal()).toMatchObject({ phase: 'finished', worktrees: move.worktrees })
  expect(mayHaveDistroWorktreeMoves(userDataPath, 'p1')).toBe(false)
  expect(listPendingDistroWorktreeWindowStores(userDataPath)).toEqual([])
  const after = saved()
  await nextStart(() => expect.unreachable())
  expect(saved()).toBe(after)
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
    repo('other', inside('other repo')),
    { ...repo('folder', inside('folder project')), kind: 'folder' }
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
  expect(
    saved()
      .repos.map(({ path }) => path)
      .slice(1)
  ).toEqual([inside('other repo'), inside('folder project')])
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
  expect(saved().repos[0]?.forgottenWorktreePaths).toEqual([OLD_SHARE, '/home/dev/feat'])
})

// The choice is only in the journal: a start that stopped before the write goes on with it.
it.each([
  ['writes', '', undefined, true],
  ['tells it could not write', 'write', true, true],
  ['tells it could not read', 'read', true, false]
])('%s the line endings the user chose, also after a stop', async (_name, fails, notSet, tried) => {
  const writes: unknown[] = []
  const git = vi.fn(async (args: string[], cwd: string) => {
    if (fails === 'read') {
      throw new Error('timed out')
    }
    if (args.includes('--get') && args.includes('--local')) {
      throw Object.assign(new Error('unset'), { code: 1 })
    }
    if (args.includes('--get')) {
      return 'true\n'
    }
    // Only once saved state is on Git for Windows.
    writes.push([cwd, args.join(' '), gitOfProject()])
    if (fails === 'write') {
      throw new Error('config is locked')
    }
    return ''
  })
  const start = () =>
    finishDistroWorktreeMoves({
      userDataPath,
      profileUserDataPath: userDataPath,
      profileId: 'p1',
      git,
      stores: []
    })
  writeDistroWorktreeMove(userDataPath, { ...move, lineEndings: 'asked' })
  profile.failAfterCommit = true
  await start()
  expect(writes).toEqual([])
  profile.failAfterCommit = false
  await start()
  await start()
  expect(writes).toEqual(
    tried ? [['C:\\app', 'config --local core.autocrlf true', 'windows-host']] : []
  )
  expect(
    listDistroWorktreeMoveNotices(userDataPath, { profileId: 'p1', projectId: 'p' })
  ).toMatchObject([{ kind: 'moved', ...(notSet && { lineEndingsNotSet: true }) }])
  expect(journal()?.lineEndings).toBe(notSet && 'failed')
})

it('sets the line endings of the other repos when one fails, and names that one', async () => {
  profile.saved = {
    ...before(),
    projects: [{ ...project, sourceRepoIds: ['r', 'r2'] }],
    repos: [repo('r', 'C:\\app'), repo('r2', 'C:\\lib')]
  }
  const written: string[] = []
  const git = async (args: string[], cwd: string) => {
    if (cwd === 'C:\\app') {
      throw new Error('timed out')
    }
    if (args.includes('--get') && args.includes('--local')) {
      throw Object.assign(new Error('unset'), { code: 1 })
    }
    if (!args.includes('--get')) {
      written.push(cwd)
    }
    return 'true\n'
  }
  writeDistroWorktreeMove(userDataPath, { ...move, lineEndings: 'asked' })
  await finishDistroWorktreeMoves({
    userDataPath,
    profileUserDataPath: userDataPath,
    profileId: 'p1',
    git,
    stores: []
  })
  expect(written).toEqual(['C:\\lib'])
  expect(
    listDistroWorktreeMoveNotices(userDataPath, { profileId: 'p1', projectId: 'p' })
  ).toMatchObject([{ lineEndingsNotSet: true, lineEndingsNotSetIn: ['C:\\app'] }])
})

it('tells what a finished move left behind until it is dismissed, also after the next store', async () => {
  const owner = { profileId: 'p1', projectId: 'p' }
  writeDistroWorktreeMove(userDataPath, move)
  expect(listDistroWorktreeMoveNotices(userDataPath, owner)).toEqual([])
  await nextStart()
  expect(listDistroWorktreeMoveNotices(userDataPath, { ...owner, projectId: 'q' })).toEqual([])
  expect(listDistroWorktreeMoveNotices(userDataPath, owner)).toMatchObject([
    {
      migrationId: 'm1',
      worktrees: [{ path: '/home/dev/feat', targetPath: TARGET, onlyInOldFolder: { total: 1 } }]
    }
  ])
  dismissDistroWorktreeMoveNotice(userDataPath, 'm1')
  recordDistroWorktreeWindowStore(userDataPath, { migrationId: 'm1', storeId: WINDOW_STORES[0]! })
  expect(listDistroWorktreeMoveNotices(userDataPath, owner)).toEqual([])
})

it('leaves only the store that failed for the next start', async () => {
  writeDistroWorktreeMove(userDataPath, move)
  await nextStart((id) => {
    if (id === 'terminal-history') {
      throw new Error('locked')
    }
  })
  expect(journal()?.rewrittenStores).toEqual(STORES.slice(1))
  const ran: string[] = []
  await nextStart((id) => ran.push(id))
  expect(ran).toEqual(['terminal-history'])
})

it('settles Git first, and changes nothing saved when that can not be done', async () => {
  writeDistroWorktreeMove(userDataPath, { ...move, phase: 'prepared' })
  isMoved.mockRejectedValueOnce(new Error('drive missing'))
  const ran: string[] = []
  await nextStart((id) => ran.push(id))
  expect(ran).toEqual([])
  expect(saved()).toEqual(before())
  expect(isFenced()).toBe(true)
  // It stopped between the last worktree and the switch: only forward.
  isMoved.mockResolvedValue(true)
  await nextStart()
  expect(Object.keys(saved().worktreeMeta)).toContain(newId)
  expect(gitOfProject()).toBe('windows-host')
})

it('keeps the project on WSL Git when the worktrees went back', async () => {
  writeDistroWorktreeMove(userDataPath, { ...move, phase: 'prepared' })
  isMoved.mockResolvedValue(false)
  putBack.mockResolvedValue('put-back')
  await nextStart()
  expect(saved()).toEqual(before())
  expect(journal()).toBeUndefined()
  expect(isFenced()).toBe(false)
})

it('changes nothing saved for a move that was taken back but left a folder', async () => {
  writeDistroWorktreeMove(userDataPath, { ...move, phase: 'left' })
  const ran: string[] = []
  await nextStart((id) => ran.push(id))
  expect(ran).toEqual([])
  expect(saved()).toEqual(before())
  expect(journal()?.phase).toBe('left')
})

it('opens no terminal in the old or the new folder until saved state follows', () => {
  loadWslMoveFence(userDataPath)
  writeDistroWorktreeMove(userDataPath, move)
  const inFolders = ['/home/dev/feat/src', 'c:\\Orca\\app\\feat', 'C:/orca/app/feat/src']
  expect(inFolders.map(isWslMoveCwdFenced)).toEqual([true, true, true])
  expect(['C:\\orca\\app', 'C:\\orca\\app\\feat2'].map(isWslMoveCwdFenced)).toEqual([false, false])
  writeDistroWorktreeMove(userDataPath, { ...move, phase: 'profile-rewritten' })
  expect(inFolders.map(isWslMoveCwdFenced)).toEqual([false, false, false])
})

it('leaves the move of another profile', async () => {
  writeDistroWorktreeMove(userDataPath, { ...move, profileId: 'p2' })
  await nextStart()
  expect(journal()?.phase).toBe('checked-out')
  expect(saved()).toEqual(before())
})

it('switches the project also when a new folder got saved data of its own, and keeps both', async () => {
  const state = before()
  state.workspaceSession.tabsByWorktree[newId] = [terminalTab('own', newId, TARGET, null)]
  profile.saved = state
  writeDistroWorktreeMove(userDataPath, move)
  await nextStart()
  expect(saved().workspaceSession).toEqual(state.workspaceSession)
  expect(saved().repos).toEqual(state.repos)
  expect(gitOfProject()).toBe('windows-host')
  expect(listPendingDistroWorktreeWindowStores(userDataPath)[0]?.movedFolders?.moved).toEqual([])
  // A start that stopped before the phase changed goes through the same worktree again.
  writeDistroWorktreeMove(userDataPath, { ...journal()!, phase: 'checked-out' })
  await nextStart()
  expect(saved().repos).toEqual(state.repos)
})

it('lets saved state follow from every repo on the same Git folder', async () => {
  const state = before()
  const linkedId = `linked::${OLD_SHARE}`
  state.repos.push(repo('linked', 'C:\\app-linked'))
  state.worktreeMeta[linkedId] = worktreeMeta('feat')
  profile.saved = state
  writeDistroWorktreeMove(userDataPath, {
    ...move,
    worktrees: [{ ...move.worktrees[0]!, repoIds: ['r', 'linked'] }]
  })
  await nextStart()
  expect(Object.keys(saved().worktreeMeta)).toEqual(
    expect.arrayContaining([newId, `linked::${TARGET}`])
  )
})

it("doesn't list the old folder as Git for Windows spells it, until the user adds it", async () => {
  writeDistroWorktreeMove(userDataPath, move)
  await nextStart()
  const isListed = (importedExternalWorktreePaths?: string[]) =>
    shouldShowWorktree({
      worktree: { path: '/home/dev/feat' },
      ownership: 'external',
      repo: { ...saved().repos[0]!, externalWorktreeVisibility: 'show' },
      isLegacyRepoForVisibility: false,
      isSelectedCheckout: false,
      importedExternalWorktreePaths
    })
  expect(isListed()).toBe(false)
  expect(isListed(['/home/dev/feat'])).toBe(true)
})

const snapshot = {
  snapshotAnsi: 'text',
  scrollbackAnsi: 'text',
  rehydrateSequences: '',
  cols: 80,
  rows: 24,
  scrollbackLines: 0,
  modes: {
    bracketedPaste: false,
    mouseTracking: false,
    applicationCursor: false,
    alternateScreen: false
  }
}
const daemonHistoryDir = () => join(userDataPath, 'terminal-history')
const saveSession = (sessionId: string, cwd: string, loggedCwd?: string): void => {
  const dir = join(daemonHistoryDir(), getHistorySessionDirName(sessionId))
  mkdirSync(dir, { recursive: true })
  const meta = { cwd: OLD_SHARE, cols: 80, rows: 24, startedAt: '', endedAt: null, exitCode: null }
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta))
  writeFileSync(
    join(dir, 'checkpoint.json'),
    JSON.stringify({ ...snapshot, cwd, generation: 1, checkpointedAt: '' })
  )
  if (loggedCwd) {
    const data = `\x1b]7;file://${loggedCwd}\x07`
    const log = [encodeLogHeader(1), encodeLogBatch(1, [{ kind: 'output', data }])]
    writeFileSync(join(dir, 'output.log'), Buffer.concat(log))
  }
}
const nextStartWithSessions = () =>
  finishDistroWorktreeMoves({
    userDataPath,
    profileUserDataPath: userDataPath,
    profileId: 'p1',
    git: vi.fn(),
    stores: wslDriveUncConversionStores({
      daemonHistoryDir: daemonHistoryDir(),
      shellHistoryRoots: [],
      orchestrationDatabasePath: '',
      chatJournalDatabasePath: ''
    }).slice(0, 1)
  })
const restoredFolder = async (sessionId: string) =>
  (
    await new HistoryReader(daemonHistoryDir()).detectColdRestore(sessionId, {
      wslDistro: 'Ubuntu'
    })
  )?.cwd

it('starts the terminals of a moved worktree in its new folder', async () => {
  const session = (pane: string, cwd: string, loggedCwd?: string): void =>
    saveSession(`${oldId}@@${pane}`, cwd, loggedCwd)
  session('slept', `${OLD_SHARE}\\src`)
  session('crashed', OLD_SHARE, '/home/dev/feat/lib')
  session('inside', `${OLD_SHARE}\\inner`)
  session('elsewhere', '\\\\wsl.localhost\\Ubuntu\\home\\dev')
  writeDistroWorktreeMove(userDataPath, move)
  await nextStartWithSessions()
  const folderOf = (pane: string) => restoredFolder(`${newId}@@${pane}`)
  expect(await Promise.all(['slept', 'crashed', 'inside', 'elsewhere'].map(folderOf))).toEqual([
    `${TARGET}\\src`,
    `${TARGET}\\lib`,
    `${OLD_SHARE}\\inner`,
    '\\\\wsl.localhost\\Ubuntu\\home\\dev'
  ])
  // Gone back to the old folder since: that is where the user is.
  const manager = new HistoryManager(daemonHistoryDir())
  manager.registerWriter(`${newId}@@slept`)
  await manager.checkpoint(`${newId}@@slept`, { ...snapshot, cwd: OLD_SHARE })
  expect(await folderOf('slept')).toBe(OLD_SHARE)
})

it('finds the new folder of a terminal last used in another worktree of the same move', async () => {
  const fix = (n: number) => ({
    ...move.worktrees[0]!,
    entry: `C:\\app\\.git\\worktrees\\fix${n}`,
    oldPath: `/home/dev/fix${n}`,
    targetPath: `C:\\orca\\app\\fix${n}`,
    targetInDistro: `/mnt/c/orca/app/fix${n}`
  })
  saveSession(`${oldId}@@in-fix`, `${DEV_SHARE}\\fix1\\src`)
  saveSession(`${oldId}@@in-kept`, `${DEV_SHARE}\\fix1\\kept`)
  const both = { ...move, worktrees: [...move.worktrees, fix(1)], stayed: ['/home/dev/fix1/kept'] }
  writeDistroWorktreeMove(userDataPath, both)
  await nextStartWithSessions()
  expect(await restoredFolder(`${newId}@@in-fix`)).toBe('C:\\orca\\app\\fix1\\src')
  expect(await restoredFolder(`${newId}@@in-kept`)).toBe(`${DEV_SHARE}\\fix1\\kept`)
})

// meta.json isn't read above its size limit, and the terminal's text with it.
it.each(['forgotten folders inside', 'worktrees in the move'])(
  'keeps the text of a terminal with very many %s',
  async (many) => {
    const names = Array.from({ length: 2000 }, (_, n) => `a-rather-long-worktree-name-${n}`)
    const isInside = many === 'forgotten folders inside'
    const others = isInside
      ? []
      : names.map((name) => ({
          ...move.worktrees[0]!,
          oldPath: `/home/dev/${name}`,
          targetPath: `C:\\orca\\app\\${name}`,
          targetInDistro: `/mnt/c/orca/app/${name}`
        }))
    writeDistroWorktreeMove(userDataPath, {
      ...move,
      worktrees: [...move.worktrees, ...others],
      stayed: isInside ? names.map((name) => `/home/dev/feat/${name}`) : []
    })
    saveSession(`${oldId}@@pane`, `${OLD_SHARE}\\src`)
    const last = isInside ? `${OLD_SHARE}\\${names[1999]}` : `${DEV_SHARE}\\${names[1999]}`
    saveSession(`${oldId}@@elsewhere`, last)
    await nextStartWithSessions()
    expect(await restoredFolder(`${newId}@@elsewhere`)).toBe(
      isInside ? last : `C:\\orca\\app\\${names[1999]}`
    )
    expect(await restoredFolder(`${newId}@@pane`)).toBe(`${TARGET}\\src`)
    // Any later write of its meta spells it with indents.
    await updateTerminalHistoryProbedCwd(
      join(daemonHistoryDir(), getHistorySessionDirName(`${newId}@@pane`)),
      '/home/dev/feat/lib'
    )
    expect(await restoredFolder(`${newId}@@pane`)).toBeDefined()
  }
)

it('leaves no saved terminal text behind when Windows locks its folder', async () => {
  const pathOf = (sessionId: string) =>
    join(daemonHistoryDir(), getHistorySessionDirName(sessionId))
  const panes = ['a-in-use', 'b-stuck', 'c-free']
  panes.forEach((pane) => saveSession(`${oldId}@@${pane}`, OLD_SHARE))
  // A handle inside blocks the old folder's rename; the second one can't get its new name at all.
  lockedRenames.add(pathOf(`${oldId}@@a-in-use`)).add(pathOf(`${newId}@@b-stuck`))
  writeDistroWorktreeMove(userDataPath, move)
  await nextStartWithSessions()
  const restored = () =>
    Promise.all(panes.map(async (pane) => (await restoredFolder(`${newId}@@${pane}`)) ?? null))
  expect(await restored()).toEqual([TARGET, null, TARGET])
  expect(journal()?.rewrittenStores).toEqual([])
  lockedRenames.clear()
  await nextStartWithSessions()
  expect(await restored()).toEqual([TARGET, TARGET, TARGET])
  expect(journal()?.rewrittenStores).toEqual(['terminal-history'])
})

it('takes folders inside along when Git made them again, with all that is saved for them', async () => {
  const target = join(userDataPath, 'feat')
  mkdirSync(join(target, 'src'), { recursive: true })
  const inOld = (name: string): string => `${OLD_SHARE}\\${name}`
  const state = before()
  const folderProject = (id: string, name: string) => ({
    ...repo(id, inOld(name)),
    kind: 'folder' as const
  })
  state.repos.push(folderProject('source', 'src'), folderProject('output', 'build'))
  state.projects.push({ ...project, id: 'source-project', sourceRepoIds: ['source'] })
  delete state.projects[1]!.localWindowsRuntimePreference
  const workspace = (id: string, name: string) => ({
    id,
    projectGroupId: 'g',
    name,
    folderPath: inOld(name),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  })
  state.folderWorkspaces = [workspace('goes', 'src'), workspace('stays', 'build')]
  const owners = [
    `source::${inOld('src')}`,
    'folder:goes',
    `output::${inOld('build')}`,
    'folder:stays'
  ]
  for (const [index, owner] of owners.entries()) {
    const name = index < 2 ? 'src' : 'build'
    state.workspaceSession.tabsByWorktree[owner] = [
      terminalTab(owner, owner, `/home/dev/feat/${name}/deep`, null)
    ]
    saveSession(`${owner}@@pane`, inOld(`${name}\\deep`))
  }
  state.workspaceSession.openFilesByWorktree = {
    [oldId]: [openFile(oldId, inOld('src\\b.ts')), openFile(oldId, inOld('build\\b.js'))]
  }
  profile.saved = state
  writeDistroWorktreeMove(userDataPath, {
    ...move,
    worktrees: [{ ...move.worktrees[0]!, targetPath: target }]
  })
  // Stopped right behind the commit: the next start finds them in saved state no more.
  profile.failAfterCommit = true
  await nextStartWithSessions()
  profile.failAfterCommit = false
  await nextStartWithSessions()

  const { repos, folderWorkspaces, workspaceSession, projects } = saved()
  const inNew = (tail: string): string => `${target}\\${tail}`
  expect(repos.slice(1).map(({ path }) => path)).toEqual([inNew('src'), inOld('build')])
  expect(folderWorkspaces.map(({ folderPath }) => folderPath)).toEqual([
    inNew('src'),
    inOld('build')
  ])
  const startsIn = Object.entries(workspaceSession.tabsByWorktree).flatMap(([owner, tabs]) =>
    tabs.map(({ startupCwd }) => [owner, startupCwd])
  )
  expect(startsIn).toEqual([
    [`r::${target}`, '/mnt/c/orca/app/feat/src'],
    [`source::${inNew('src')}`, '/mnt/c/orca/app/feat/src/deep'],
    ['folder:goes', inNew('src\\deep')],
    [owners[2], '/home/dev/feat/build/deep'],
    ['folder:stays', '/home/dev/feat/build/deep']
  ])
  const files = workspaceSession.openFilesByWorktree?.[`r::${target}`]
  expect(files?.map(({ filePath }) => filePath)).toEqual([inNew('src\\b.ts'), inOld('build\\b.js')])
  const sessions = [`source::${inNew('src')}`, 'folder:goes', owners[2], 'folder:stays']
  expect(await Promise.all(sessions.map((owner) => restoredFolder(`${owner}@@pane`)))).toEqual([
    inNew('src\\deep'),
    inNew('src\\deep'),
    inOld('build\\deep'),
    inOld('build\\deep')
  ])
  // Its terminals ran in the distro only because of the share path.
  expect(projects[1]?.localWindowsRuntimePreference).toEqual({
    kind: 'wsl',
    distro: 'Ubuntu',
    git: 'windows-host'
  })
})
