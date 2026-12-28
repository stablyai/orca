import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { createNativeChatFileLinkExistence } from './native-chat-file-link-existence'
import { nativeChatLinkActions } from './native-chat-link-target-actions'
import { createWslMovedChatFileLinkContextSelector } from './wsl-moved-chat-file-link-context'
import { reportUnresolvedChatFileLink } from './wsl-moved-chat-host-access'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  callRuntimeRpc: vi.fn().mockRejectedValue(new Error('offline'))
}))

const HOST = 'runtime:wsl%3AUbuntu'
const OLD_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo'
const OLD_KEY = `repo-1::${OLD_ROOT}`

const contextOf = () =>
  createWslMovedChatFileLinkContextSelector('tab-kept')(useAppStore.getState())

function hostLists(repoId: string, path = '/home/dev/repo'): void {
  useAppStore.setState({
    repos: [
      {
        id: repoId,
        path: '/home/dev/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: {
      [repoId]: [makeWorktree({ id: `${repoId}::${path}`, repoId, path, hostId: HOST })]
    }
  })
}

function chatRanIn(oldRoot: string): void {
  const worktreeId = `repo-1::${oldRoot}`
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [worktreeId]: [makeStructuredChatTab({ id: 'tab-kept', entityId: 'kept-chat', worktreeId })]
    }
  })
}

beforeEach(() => {
  useAppStore.setState({
    wslMovedProjects: [
      {
        kind: 'repo',
        id: 'repo-1',
        displayName: 'repo',
        path: OLD_ROOT,
        distro: 'Ubuntu',
        localChatIds: ['kept-chat']
      }
    ],
    runtimeEnvironments: [
      {
        ...runtimeEnvironment('wsl:Ubuntu', 'r1', 1),
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
      }
    ],
    tabsByWorktree: {},
    unifiedTabsByWorktree: {
      [OLD_KEY]: [
        makeStructuredChatTab({ id: 'tab-kept', entityId: 'kept-chat', worktreeId: OLD_KEY })
      ]
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  ['a.txt', '/home/dev/repo/a.txt'],
  ['src\\a.ts', '/home/dev/repo/src/a.ts'],
  ['\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo\\a.txt', '/home/dev/repo/a.txt'],
  ['//wsl$/ubuntu/home/dev/other/b.md', '/home/dev/other/b.md'],
  ['/home/dev/repo/a.txt', '/home/dev/repo/a.txt'],
  ['C:\\Users\\dev\\shot.png', '/mnt/c/Users/dev/shot.png']
])('opens %s from a moved chat as the host’s %s', (path, expected) => {
  hostLists('repo-1')
  const context = contextOf()
  expect(context).toMatchObject({
    worktreeId: 'repo-1::/home/dev/repo',
    runtimeEnvironmentId: 'wsl:Ubuntu'
  })
  expect(nativeChatLinkActions(createNativeChatFileHref(path), context)?.destination).toBe(expected)
})

const DRIVE_TREE = 'C:\\trees\\app-wt'
it.each([
  ['a worktree on a Windows drive', DRIVE_TREE, 'a.txt', '/mnt/c/trees/app-wt/a.txt'],
  ['a worktree on a Windows drive', DRIVE_TREE, 'src/a.txt', '/mnt/c/trees/app-wt/src/a.txt'],
  [
    'a worktree on a Windows drive',
    DRIVE_TREE,
    `${DRIVE_TREE}\\a.txt`,
    '/mnt/c/trees/app-wt/a.txt'
  ],
  ['a worktree in other letter case', 'C:\\Trees\\App-WT', 'a.txt', '/mnt/c/trees/app-wt/a.txt'],
  ['a worktree the host does not list', 'D:\\trees\\wt', 'a.txt', '/mnt/d/trees/wt/a.txt'],
  ['a removed worktree', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt', 'a.txt', '/home/dev/wt/a.txt'],
  ['a worktree on a network share', '\\\\nas\\trees\\wt', 'a.txt', undefined]
])('never opens the project’s own file from %s (%s): %s', (_name, oldRoot, path, expected) => {
  hostLists('repo-1')
  const { worktreesByRepo } = useAppStore.getState()
  const tree = '/mnt/c/trees/app-wt'
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [
        ...worktreesByRepo['repo-1']!,
        makeWorktree({ id: `repo-1::${tree}`, repoId: 'repo-1', path: tree, hostId: HOST })
      ]
    }
  })
  chatRanIn(oldRoot)
  const context = contextOf()
  expect(nativeChatLinkActions(createNativeChatFileHref(path), context)?.destination).toBe(expected)
  if (oldRoot.toLowerCase() === DRIVE_TREE.toLowerCase()) {
    expect(context?.worktreeId).toBe(`repo-1::${tree}`)
  }
})

it.each([
  ['Z:\\repo', '/home/dev/repo/a.txt'],
  ['Z:\\repo\\trees\\wt', '/home/dev/repo/trees/wt/a.txt'],
  // Beside the project, so where the letter points is unknown.
  ['Z:\\trees\\wt', '/mnt/z/trees/wt/a.txt']
])('reads a chat’s folder %s of a project on a mapped drive as %s', (oldRoot, expected) => {
  hostLists('repo-1')
  const [project] = useAppStore.getState().wslMovedProjects
  useAppStore.setState({ wslMovedProjects: [{ ...project!, path: 'Z:\\repo' }] })
  chatRanIn(oldRoot)
  for (const path of ['a.txt', `${oldRoot}\\a.txt`]) {
    expect(nativeChatLinkActions(createNativeChatFileHref(path), contextOf())?.destination).toBe(
      expected
    )
  }
})

it('finds the project the host lists under a new id', () => {
  hostLists('repo-2')
  expect(contextOf()?.worktreeId).toBe('repo-2::/home/dev/repo')
})

it('says why when the host no longer lists the project', () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('toast')
  const context = contextOf()
  expect(nativeChatLinkActions(createNativeChatFileHref('a.txt'), context)).toBeNull()
  reportUnresolvedChatFileLink('a.txt', context!)
  expect(error).toHaveBeenCalledOnce()
})

const SHARE = '\\\\nas\\trees\\wt'
it.each([
  [`${OLD_ROOT}\\a.txt`, '/home/dev/repo/a.txt'],
  ['/home/dev/repo/a.txt', '/home/dev/repo/a.txt'],
  [`${SHARE}\\a.txt`, undefined],
  ['~/a.txt', undefined]
])('reads %s in a chat from a network share as %s', (path, expected) => {
  hostLists('repo-1')
  chatRanIn(SHARE)
  expect(nativeChatLinkActions(createNativeChatFileHref(path), contextOf())?.destination).toBe(
    expected
  )
})

it('does not say the project is gone when only the chat’s folder is unknown', () => {
  hostLists('repo-1')
  chatRanIn(SHARE)
  const error = vi.spyOn(toast, 'error').mockReturnValue('toast')
  reportUnresolvedChatFileLink('a.txt', contextOf()!)
  expect(error).toHaveBeenCalledOnce()
  expect(JSON.stringify(error.mock.calls)).not.toContain('Ubuntu')
})

it('checks a Windows path in the chat’s text at its Linux path on the host', async () => {
  hostLists('repo-1')
  const { worktreeId, worktreePath, runtimeEnvironmentId, pathBase, wslMove } = contextOf()!
  const pathExists = vi.fn(async () => true)
  const existence = createNativeChatFileLinkExistence(
    {
      cwd: pathBase ?? worktreePath,
      worktreeId,
      worktreePath,
      runtimeEnvironmentId,
      connectionId: null,
      wslMove
    },
    pathExists
  )
  const [link] = extractTerminalFileLinks(`${OLD_ROOT}\\src\\a.ts`, true)
  existence.watch().getSnapshot().check(link)
  await vi.waitFor(() =>
    expect(pathExists).toHaveBeenCalledWith(expect.anything(), '/home/dev/repo/src/a.ts', true)
  )
})

it('wakes an idle host for the open itself', async () => {
  hostLists('repo-1')
  nativeChatLinkActions(createNativeChatFileHref('a.txt'), contextOf())?.primary.run()
  await vi.waitFor(() =>
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'wsl:Ubuntu' },
      expect.anything(),
      undefined,
      expect.objectContaining({ wake: true })
    )
  )
})
