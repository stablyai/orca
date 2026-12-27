import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { DistroWorktreeMoveCheck } from '#shared/wsl-move/distro-worktree-move-types'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import {
  repo,
  terminalTab,
  worktreeMeta
} from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import type { DistroMoveDriveLinks } from './distro-worktree-drive-links'
import * as branchMove from './distro-worktree-move-git'
import { listDistroWorktreeMoves } from './distro-worktree-move-journal'
import * as plan from './distro-worktree-move-plan'
import {
  startDistroWorktreeMove,
  type DistroWorktreeMoveStartDeps
} from './distro-worktree-move-start'

vi.mock('./distro-worktree-move-git')
vi.mock('./distro-worktree-move-plan')
const moveBranch = vi.mocked(branchMove.moveBranchToTarget)
const putBack = vi.mocked(branchMove.putBranchBack)

type Movable = Extract<DistroWorktreeMoveCheck, { canMove: true }>
const movable = (name: string): Movable => ({
  path: `/home/dev/${name}`,
  canMove: true,
  branch: `refs/heads/${name}`,
  commit: 'a'.repeat(40),
  targetPath: `C:\\orca\\app\\${name}`,
  onlyInOldFolder: { names: ['.env'], total: 1 }
})
const idOf = (name: string): string => `r::\\\\wsl.localhost\\Ubuntu\\home\\dev\\${name}`
const agentRecord = (worktreeId: string) => ({
  paneKey: 't:1',
  worktreeId,
  agent: 'claude' as const,
  providerSession: { key: 'session_id' as const, id: 's' },
  prompt: '',
  state: 'done' as const,
  capturedAt: 0,
  updatedAt: 0
})

let userDataPath: string
let saved: PersistedState
let checks: DistroWorktreeMoveCheck[]
let blockers: WslDriveProjectBlocker[]
let order: string[]
let drive: DistroMoveDriveLinks
let deps: DistroWorktreeMoveStartDeps

const start = (names = ['one', 'two']) =>
  startDistroWorktreeMove(deps, {
    projectId: 'p',
    worktrees: names.map(movable),
    alignLineEndings: false
  })
const phases = () => listDistroWorktreeMoves(userDataPath).map(({ phase }) => phase)

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'distro-move-start-'))
  const state = getDefaultPersistedState('/home/me')
  saved = {
    ...state,
    repos: [repo('r', 'C:\\app')],
    worktreeMeta: { [idOf('one')]: worktreeMeta('one'), [idOf('two')]: worktreeMeta('two') }
  }
  checks = [movable('one'), movable('two')]
  blockers = [
    { kind: 'wsl-authored-worktrees', repoId: 'r', paths: ['/home/dev/one', '/home/dev/two'] }
  ]
  order = []
  drive = { links: [], paths: [], blocked: [] }
  vi.mocked(plan.checkDistroWorktrees).mockImplementation(
    async (_deps, _project, _confirmed, only) => ({
      outcome: 'checked',
      distro: 'Ubuntu',
      recordedPaths: ['/home/dev/one', '/home/dev/two', '/home/dev/drive-made'],
      worktrees: checks
        .filter(({ path }) => !only || only === path)
        .map((check) => ({
          repoIds: ['r'],
          repoPath: 'C:\\app',
          entry: `C:\\app\\.git\\worktrees${check.path}`,
          check
        }))
    })
  )
  moveBranch.mockImplementation(async (_git, { branch }) => void order.push(`move ${branch}`))
  putBack.mockResolvedValue('put-back')
  deps = {
    userDataPath,
    profileId: 'p1',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checks and Git steps that use it are mocked.
    plan: { runWindowsGit: vi.fn() } as unknown as DistroWorktreeMoveStartDeps['plan'],
    inDistro: (_distro, path) => path.replace('C:', '/mnt/c').replaceAll('\\', '/'),
    previewProject: async () => ({ projectId: 'p', distro: 'Ubuntu', repos: [], blockers }),
    planDriveLinks: async () => drive,
    alignLineEndings: vi.fn(async () => void order.push('line endings')),
    readProfileState: async () => saved,
    hasAgentTerminal: async () => false,
    pause: vi.fn(async () => {
      order.push('sleep')
      return { panes: [] }
    }),
    restart: vi.fn(() => void order.push('restart')),
    now: () => new Date(0)
  }
})
afterEach(() => {
  vi.resetAllMocks()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('sleeps the terminals of both, then moves both, then restarts once', async () => {
  expect(await start()).toEqual({ outcome: 'restarting' })
  expect(order).toEqual(['sleep', 'move refs/heads/one', 'move refs/heads/two', 'restart'])
  const [scope] = vi.mocked(deps.pause).mock.calls[0] ?? []
  expect(scope?.workspaceIds).toEqual([idOf('one'), idOf('two')])
  expect(listDistroWorktreeMoves(userDataPath)).toMatchObject([
    {
      worktrees: [
        {
          oldPath: '/home/dev/one',
          targetInDistro: '/mnt/c/orca/app/one',
          onlyInOldFolder: { names: ['.env'], total: 1 }
        },
        { oldPath: '/home/dev/two' }
      ],
      stayed: ['/home/dev/drive-made']
    }
  ])
  expect(await start()).toEqual({ outcome: 'move-pending' })
})

it('also sleeps the terminals of folders inside, and an agent asleep there blocks it', async () => {
  const inside = `${idOf('one').slice('r::'.length)}\\src`
  saved.repos.push({ ...repo('inner', inside), kind: 'folder' })
  saved.folderWorkspaces = [
    {
      id: 'fw',
      projectGroupId: 'g',
      name: 'src',
      folderPath: inside,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      createdAt: 0,
      updatedAt: 0
    }
  ]
  const record = agentRecord('folder:fw')
  saved.workspaceSession.sleepingAgentSessionsByPaneKey = { [record.paneKey]: record }
  expect(await start()).toEqual({
    outcome: 'agents-open',
    openChats: [],
    folders: ['/home/dev/one/src']
  })
  expect(order).toEqual([])
  saved.workspaceSession.sleepingAgentSessionsByPaneKey = {}
  expect(await start()).toEqual({ outcome: 'restarting' })
  const [scope] = vi.mocked(deps.pause).mock.calls[0] ?? []
  expect(scope?.workspaceIds).toEqual(
    expect.arrayContaining([idOf('one'), idOf('two'), `inner::${inside}`, 'folder:fw'])
  )
})

it('writes line endings only when asked, and only once all moved', async () => {
  const worktrees = ['one', 'two'].map(movable)
  await startDistroWorktreeMove(deps, { projectId: 'p', worktrees, alignLineEndings: true })
  expect(order.slice(-3)).toEqual(['move refs/heads/two', 'line endings', 'restart'])
})

it('lets only one of two clicks at the same time move anything', async () => {
  const [first, second] = await Promise.all([start(), start()])
  expect([first.outcome, second.outcome]).toEqual(['restarting', 'move-pending'])
  expect(order).toEqual(['sleep', 'move refs/heads/one', 'move refs/heads/two', 'restart'])
})

it.each<[string, () => void, string]>([
  [
    'a worktree has another commit than confirmed',
    () => (checks[1] = { ...movable('two'), commit: 'b'.repeat(40) }),
    'changed'
  ],
  [
    'a worktree can not move any more',
    () => {
      checks[1] = { path: '/home/dev/two', canMove: false, blocker: { kind: 'locked' } }
    },
    'changed'
  ],
  [
    'the new folder has saved data of its own',
    () => {
      const target = 'r::C:\\orca\\app\\two'
      const { tabsByWorktree } = saved.workspaceSession
      tabsByWorktree[idOf('two')] = [terminalTab('a', idOf('two'), '/', null)]
      tabsByWorktree[target] = [terminalTab('b', target, 'C:\\', null)]
    },
    'saved-data-conflict'
  ],
  [
    'an agent sleeps in a worktree',
    () => {
      const record = agentRecord(idOf('two'))
      saved.workspaceSession.sleepingAgentSessionsByPaneKey = { [record.paneKey]: record }
    },
    'agents-open'
  ],
  [
    'the project has another worktree in the distro than confirmed',
    () => checks.push(movable('three')),
    'changed'
  ],
  ['a confirmed worktree has gone since', () => checks.splice(1), 'changed'],
  [
    'Git for Windows can not take over a worktree on the drive',
    () => (drive.blocked = [{ path: '/mnt/c/x', reason: 'unreadable' }]),
    'drive-worktrees-blocked'
  ],
  [
    'something else keeps the project on WSL Git',
    () => blockers.push({ kind: 'worktree-links-unreadable', repoId: 'r', path: 'C:\\app' }),
    'project-blocked'
  ],
  ['an agent runs in a terminal', () => (deps.hasAgentTerminal = async () => true), 'agents-open']
])('touches no terminal and no folder when %s', async (_name, change, outcome) => {
  change()
  expect(await start()).toMatchObject({ outcome })
  expect(order).toEqual([])
  expect(phases()).toEqual([])
})

it('names the folder where an agent runs', async () => {
  deps.hasAgentTerminal = async ({ workspaceIds }) => workspaceIds.includes(idOf('two'))
  expect(await start()).toEqual({
    outcome: 'agents-open',
    openChats: [],
    folders: ['/home/dev/two']
  })
})

it('names the open chats, and touches nothing', async () => {
  const chat = {
    id: 'chat',
    entityId: 'chat',
    groupId: 'g',
    worktreeId: idOf('two'),
    contentType: 'agent-session' as const,
    label: 'Fix login',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
  saved.workspaceSession.unifiedTabs = {
    [idOf('two')]: [chat, { ...chat, id: 'named', entityId: 'named', customLabel: 'Release' }]
  }
  expect(await start()).toEqual({
    outcome: 'agents-open',
    openChats: ['Fix login', 'Release'],
    folders: ['/home/dev/two']
  })
  expect(order).toEqual([])
})

it('changes and restarts nothing when the last check breaks off', async () => {
  const check = vi.mocked(plan.checkDistroWorktrees).getMockImplementation()!
  vi.mocked(plan.checkDistroWorktrees)
    .mockImplementationOnce(check)
    .mockRejectedValue(new Error('drive missing'))
  expect(await start()).toMatchObject({
    outcome: 'not-moved',
    worktrees: [
      { outcome: 'changed', check: { blocker: { kind: 'check-failed' } } },
      { outcome: 'put-back', detail: null }
    ]
  })
  expect(order).toEqual(['sleep'])
  expect(phases()).toEqual([])
})

it('moves nothing when Sleep left an agent to resume', async () => {
  deps.pause = async () => {
    const record = agentRecord(idOf('one'))
    saved.workspaceSession.sleepingAgentSessionsByPaneKey = { [record.paneKey]: record }
    return { panes: [] }
  }
  expect(await start()).toEqual({
    outcome: 'agents-open',
    openChats: [],
    folders: ['/home/dev/one']
  })
  expect(order).toEqual([])
})

it('does not restart when they went back', async () => {
  moveBranch.mockRejectedValue(new Error('disk full'))
  expect(await start()).toMatchObject({ outcome: 'not-moved' })
  expect(order).toEqual(['sleep'])
})

it('restarts, and starts no other move, when only a startup can settle it', async () => {
  moveBranch.mockRejectedValue(new Error('git died'))
  putBack.mockRejectedValue(new Error('drive missing'))
  expect(await start()).toEqual({ outcome: 'restarting-unsettled', detail: 'drive missing' })
  expect(order).toEqual(['sleep', 'restart'])
  expect(phases()).toEqual(['prepared'])
  expect(await start()).toEqual({ outcome: 'move-pending' })
})
