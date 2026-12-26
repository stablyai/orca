import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { DistroWorktreeMoveCheck } from '../../../../shared/wsl-move/distro-worktree-move-types'
import {
  repo,
  terminalTab,
  worktreeMeta
} from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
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
const recover = vi.mocked(branchMove.recoverBranchMove)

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
let order: string[]
let deps: DistroWorktreeMoveStartDeps

const start = (names = ['one', 'two']) =>
  startDistroWorktreeMove(deps, { projectId: 'p', repoId: 'r', worktrees: names.map(movable) })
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
  order = []
  vi.mocked(plan.checkDistroWorktrees).mockImplementation(async (_deps, _request, only) => ({
    outcome: 'checked',
    distro: 'Ubuntu',
    repoPath: 'C:\\app',
    recordedPaths: ['/home/dev/one', '/home/dev/two', '/home/dev/three'],
    worktrees: checks
      .filter(({ path }) => only?.has(path))
      .map((check) => ({ entry: `C:\\app\\.git\\worktrees${check.path}`, check }))
  }))
  moveBranch.mockImplementation(async (_git, { branch }) => void order.push(`move ${branch}`))
  recover.mockResolvedValue('put-back')
  deps = {
    userDataPath,
    profileId: 'p1',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checks and Git steps that use it are mocked.
    plan: { runWindowsGit: vi.fn() } as unknown as DistroWorktreeMoveStartDeps['plan'],
    inDistro: (_distro, path) => path.replace('C:', '/mnt/c').replaceAll('\\', '/'),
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
  expect(await start()).toMatchObject({
    outcome: 'restarting',
    worktrees: [{ outcome: 'checked-out' }, { outcome: 'checked-out' }]
  })
  expect(order).toEqual(['sleep', 'move refs/heads/one', 'move refs/heads/two', 'restart'])
  const [scope] = vi.mocked(deps.pause).mock.calls[0] ?? []
  expect(scope?.workspaceIds).toEqual([idOf('one'), idOf('two')])
  const moves = listDistroWorktreeMoves(userDataPath)
  expect(moves.find(({ oldPath }) => oldPath === '/home/dev/one')).toMatchObject({
    targetInDistro: '/mnt/c/orca/app/one',
    stayed: ['/home/dev/two', '/home/dev/three'],
    onlyInOldFolder: { names: ['.env'], total: 1 }
  })
  expect(await start()).toEqual({ outcome: 'move-pending' })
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
  ['an agent runs in a terminal', () => (deps.hasAgentTerminal = async () => true), 'agents-open']
])('touches no terminal and no folder when %s', async (_name, change, outcome) => {
  change()
  expect(await start()).toMatchObject({ outcome })
  expect(order).toEqual([])
  expect(phases()).toEqual([])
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
  expect(await start()).toEqual({ outcome: 'agents-open', openChats: ['Fix login', 'Release'] })
  expect(order).toEqual([])
})

it('changes and restarts nothing when the last check breaks off', async () => {
  const check = vi.mocked(plan.checkDistroWorktrees).getMockImplementation()!
  vi.mocked(plan.checkDistroWorktrees)
    .mockImplementationOnce(check)
    .mockRejectedValue(new Error('drive missing'))
  expect(await start(['one'])).toMatchObject({
    outcome: 'not-moved',
    worktrees: [{ outcome: 'changed', check: { blocker: { kind: 'check-failed' } } }]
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
  expect(await start()).toEqual({ outcome: 'agents-open', openChats: [] })
  expect(order).toEqual([])
})

it('goes on with the next worktree when one goes back', async () => {
  moveBranch.mockRejectedValueOnce(new Error('disk full'))
  expect(await start()).toMatchObject({
    outcome: 'restarting',
    worktrees: [{ outcome: 'put-back' }, { outcome: 'checked-out' }]
  })
})

it('does not restart when nothing moved', async () => {
  moveBranch.mockRejectedValue(new Error('disk full'))
  expect(await start()).toMatchObject({ outcome: 'not-moved' })
  expect(order).toEqual(['sleep'])
})

it('restarts, and starts no other move, when only a startup can settle one', async () => {
  moveBranch.mockRejectedValue(new Error('git died'))
  recover.mockRejectedValue(new Error('drive missing'))
  expect(await start()).toEqual({
    outcome: 'restarting',
    worktrees: [{ path: '/home/dev/one', outcome: 'unsettled', detail: 'drive missing' }]
  })
  expect(moveBranch).toHaveBeenCalledTimes(1)
  expect(phases()).toEqual(['prepared'])
})
