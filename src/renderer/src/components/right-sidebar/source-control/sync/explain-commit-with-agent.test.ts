import { expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows' })
  vi.stubGlobal('window', { api: { gh: { enqueuePRRefresh: async () => {} } } })
})
vi.mock('@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts', () => ({
  resolveDefaultAgentForWorktreeNewTab: async () => 'gemini'
}))

import { useAppStore } from '@/store'
import { createOwnerWindowAgentLaunchHandler } from '@/app-shell/window-ownership/window-ownership-agent-launch-listener'
import { explainCommitWithDefaultAgent } from './explain-commit-with-agent'

const CHILD = 'child::C:\\work\\child'
const FOLDER = 'folder:f1'

// Catches the person being left in the folder while the agent starts out of sight in the repository's own workspace.
it('starts the agent in a WSL repository’s own workspace and shows it, not in the folder', async () => {
  const repo = {
    id: 'child',
    path: 'C:\\work\\child',
    projectGroupId: 'g',
    executionHostId: 'local'
  }
  const wsl = { kind: 'wsl', distro: 'Ubuntu' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
  useAppStore.setState({
    activeWorktreeId: FOLDER,
    repos: [repo],
    projects: [{ id: 'child', sourceRepoIds: ['child'], localWindowsRuntimePreference: wsl }],
    projectGroups: [{ id: 'g', parentGroupId: null, executionHostId: 'local' }],
    folderWorkspaces: [
      {
        id: 'f1',
        projectGroupId: 'g',
        name: 'work',
        folderPath: 'C:\\work',
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      child: [
        { id: CHILD, repoId: 'child', path: 'C:\\work\\child', branch: 'main', hostId: 'local' }
      ]
    },
    detectedAgentIds: ['gemini'],
    localDetectedAgentIdsByContext: { host: ['gemini'], 'child:wsl:Ubuntu': ['gemini'] }
  } as never)

  await explainCommitWithDefaultAgent(CHILD, {
    id: 'abc',
    parentIds: [],
    subject: 'change',
    message: 'change'
  })

  const { tabsByWorktree, activeWorktreeId } = useAppStore.getState()
  expect(tabsByWorktree[FOLDER] ?? []).toEqual([])
  expect(tabsByWorktree[CHILD]?.map((tab) => tab.launchAgent)).toEqual(['gemini'])
  expect(activeWorktreeId).toBe(CHILD)
})

// Catches the person being moved into a checkout that has no sidebar row to come back to.
it('keeps the agent for a multi-repo workspace’s second repository in that workspace', async () => {
  const [task, lib] = ['app::/t/app', 'lib::/t/lib']
  const taskFolderMembers = [{ sourcePath: '/s/lib', checkoutPath: '/t/lib' }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
  useAppStore.setState({
    activeWorktreeId: task,
    repos: ['app', 'lib'].map((id) => ({ id, path: `/s/${id}`, executionHostId: 'local' })),
    worktreesByRepo: {
      app: [{ id: task, repoId: 'app', path: '/t/app', hostId: 'local', taskFolderMembers }],
      lib: [{ id: lib, repoId: 'lib', path: '/t/lib', hostId: 'local' }]
    },
    tabsByWorktree: {}
  } as never)

  const item = { id: 'abc', parentIds: [], subject: 'change', message: 'change' }
  await explainCommitWithDefaultAgent(lib, item, '/t/lib', task)

  const { tabsByWorktree, activeWorktreeId } = useAppStore.getState()
  expect(tabsByWorktree[lib] ?? []).toEqual([])
  expect(tabsByWorktree[task]?.map((tab) => tab.startupCwd)).toEqual(['/t/lib'])
  expect(activeWorktreeId).toBe(task)
})

const TWIN = 'app::/s/app'

async function handOver(hostId: 'local' | 'ssh:box', activeView: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
  useAppStore.setState({
    activeView,
    activeWorktreeId: TWIN,
    activeWorkspaceExecutionHostId: 'local',
    sshConnectionStates: new Map([['box', { status: 'connected', remotePlatform: 'linux' }]]),
    repos: [
      { id: 'app', path: '/s/app', executionHostId: 'local' },
      { id: 'app', path: '/s/app', executionHostId: 'ssh:box', connectionId: 'box' }
    ],
    worktreesByRepo: {
      app: ['local', 'ssh:box'].map((id) => ({
        id: TWIN,
        repoId: 'app',
        path: '/s/app',
        branch: 'main',
        hostId: id
      }))
    },
    tabsByWorktree: {}
  } as never)
  const item = { id: 'abc', parentIds: [], subject: 'change', message: 'change' }
  const reply = vi.fn()
  await createOwnerWindowAgentLaunchHandler({
    get: () => Promise.reject(new Error('unused')),
    replyLaunchAgentResult: reply
  }).handle({
    requestId: `${hostId}-${activeView}`,
    workspace: { hostId, workspaceKey: TWIN },
    payload: { kind: 'foreground', action: 'explain-commit', item }
  })
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true }))
  await vi.waitFor(() => expect(useAppStore.getState().tabsByWorktree[TWIN]).toHaveLength(1))
  return useAppStore.getState()
}

// Catches an agent handed to another window starting behind the page that window shows.
it('brings the workspace in front of Settings for a request from another window', async () => {
  expect((await handOver('local', 'settings')).activeView).toBe('terminal')
})

// Catches the agent running on the wrong computer when two have the same workspace.
it('starts a request from another window on the computer it names', async () => {
  expect((await handOver('ssh:box', 'terminal')).activeWorkspaceExecutionHostId).toBe('ssh:box')
})
