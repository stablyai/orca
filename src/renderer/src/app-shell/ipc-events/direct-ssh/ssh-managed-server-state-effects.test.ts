// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { applySshManagedServerTransition } from './ssh-managed-server-state-effects'

const answers = vi.hoisted((): { server: () => Promise<{ repos: unknown[] }> } => ({
  server: async () => ({ repos: [] })
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async (_target: unknown, method: string) =>
    method === 'repo.list' ? answers.server() : { groups: [], folderWorkspaces: [] }
}))

const SERVER = 'server'
const project = (id: string, path: string, more: Partial<Repo> = {}): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...more
})
let hosts = 0
let host = ''
let listedHere: Repo[] = []

const here = (id: string, path: string): Repo => project(id, path, { connectionId: host })
const workspace = (id: string) => `${id}::/home/u/${id}`
const shown = (): string[] =>
  useAppStore
    .getState()
    .repos.map((repo) => `${repo.id} ${repo.executionHostId?.split(':')[0]}`)
    .toSorted()

const managed: Pick<SshConnectionState, 'managedServer'> = {
  managedServer: { kind: 'managed', environmentId: SERVER }
}
const refused: Pick<SshConnectionState, 'managedServer'> = {
  managedServer: { kind: 'relay', reason: 'source_changed' }
}

/** Whether this computer holds projects of the host no move took. */
async function serverAnswers(state: typeof managed, holdsUnmoved: boolean): Promise<void> {
  applySshManagedServerTransition(host, undefined, {
    ...state,
    ...(holdsUnmoved ? { unmovedProjectsServerId: SERVER } : {})
  })
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise(setImmediate)
  }
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  hosts += 1
  host = `ssh-${hosts}`
  // The older Orca added `unmoved` after `moved` went to the server.
  listedHere = [here('moved', '/home/u/moved'), here('unmoved', '/home/u/unmoved')]
  answers.server = async () => ({ repos: [project('moved', '/home/u/moved/')] })
  Object.assign(window, {
    api: {
      repos: { list: async () => listedHere },
      projectGroups: { list: async () => [] },
      folderWorkspaces: { list: async () => [] },
      runtimeEnvironments: { list: async () => [publicRuntimeEnvironment({ id: SERVER })] }
    }
  })
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    refreshRuntimeEnvironmentStatus: async () => true,
    worktreesByRepo: {
      unmoved: [
        makeWorktree({
          id: workspace('unmoved'),
          repoId: 'unmoved',
          path: '/home/u/unmoved',
          hostId: `ssh:${host}`
        })
      ]
    }
  })
  await useAppStore.getState().fetchRepos({ runtimeEnvironmentId: null })
})

it.each([
  ['answered', managed],
  ['refused the connect', refused]
])('keeps a project no move took once its host %s, open as it was', async (_, state) => {
  useAppStore.setState({
    activeWorktreeId: workspace('unmoved'),
    activeWorkspaceExecutionHostId: `ssh:${host}`,
    lastVisitedAtByWorktreeId: { [`ssh:${host}|${workspace('unmoved')}`]: 7 }
  })
  await serverAnswers(state, true)
  expect(shown()).toEqual(['moved runtime', 'unmoved ssh'])

  const { activeWorktreeId, lastVisitedAtByWorktreeId, worktreesByRepo } = useAppStore.getState()
  expect(activeWorktreeId).toBe(workspace('unmoved'))
  expect(lastVisitedAtByWorktreeId).toEqual({ [`ssh:${host}|${workspace('unmoved')}`]: 7 })
  expect(worktreesByRepo.unmoved).toHaveLength(1)
})

it.each([
  ['answered', managed],
  ['refused the connect', refused]
])('follows an open workspace to its project’s other id once its host %s', async (_, state) => {
  const moved = makeWorktree({
    id: 'server-id::/home/u/moved',
    repoId: 'server-id',
    path: '/home/u/moved',
    hostId: `runtime:${SERVER}`
  })
  answers.server = async () => ({ repos: [project('server-id', '/home/u/moved')] })
  useAppStore.setState({
    activeWorktreeId: workspace('moved'),
    activeWorkspaceExecutionHostId: `ssh:${host}`
  })
  await serverAnswers(state, true)
  expect(shown()).toEqual(['server-id runtime', 'unmoved ssh'])
  useAppStore.setState(({ worktreesByRepo }) => ({
    worktreesByRepo: {
      ...worktreesByRepo,
      'server-id': [moved]
    }
  }))
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  expect([activeWorktreeId, activeWorkspaceExecutionHostId]).toEqual([
    'server-id::/home/u/moved',
    `runtime:${SERVER}`
  ])
})

it('closes the open workspace of a project that neither list has', async () => {
  useAppStore.setState({
    activeWorktreeId: workspace('left'),
    activeWorkspaceExecutionHostId: `ssh:${host}`
  })
  await serverAnswers(refused, true)
  expect(useAppStore.getState().activeWorktreeId).toBeNull()
})

it('shows the moved project once after this computer lists its projects again', async () => {
  await serverAnswers(managed, true)
  await useAppStore.getState().fetchRepos({ runtimeEnvironmentId: null })
  await useAppStore.getState().fetchReposForAllHosts({ remoteHosts: 'skip' })
  expect(shown()).toEqual(['moved runtime', 'unmoved ssh'])
})

it('keeps a project at the path of one on another SSH host of the server', async () => {
  answers.server = async () => ({
    repos: [project('nested', '/home/u/unmoved', { connectionId: 'its-own-host' })]
  })
  await serverAnswers(managed, true)
  expect(shown()).toEqual(['moved ssh', 'nested runtime', 'unmoved ssh'])
})

it('shows only the server’s projects once the rest has moved too', async () => {
  await serverAnswers(managed, true)
  listedHere = []
  answers.server = async () => ({
    repos: [project('moved', '/home/u/moved'), project('unmoved', '/home/u/unmoved')]
  })
  await serverAnswers(managed, false)
  expect(shown()).toEqual(['moved runtime', 'unmoved runtime'])
})
