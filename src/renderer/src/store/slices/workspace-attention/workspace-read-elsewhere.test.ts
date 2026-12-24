// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { activateWebRuntimeSessionWorktree } from '@/runtime/web-session-tabs-sync/actions/web-runtime-worktree-activation'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

vi.mock('@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: async () => {},
  scheduleRuntimeWorktreeRecoveryRefresh: () => {}
}))

const initialState = useAppStore.getInitialState()

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initialState, true)
})

const finishes = (workspaceId: string, sessionId: string) =>
  useAppStore.getState().markAgentAttentionUnread({
    workspaceId,
    subjectKey: chatPaneKey(sessionId),
    groupId: null,
    reason: 'agent-completion'
  })

const arrivesOn = (worktreeId: string, tabId: string, sessionId: string) =>
  useAppStore
    .getState()
    .readOnScreenAttention(
      { workspaceIds: [worktreeId], targets: [{ worktreeId, tabId, sessionId }] },
      { screenArrived: true }
    )

it.each([
  { shown: 'a row another client read', staleList: false, flagAfterReading: false },
  { shown: 'a list older than the saved raise', staleList: true, flagAfterReading: true }
])(
  'after $shown, reading new news leaves the flag $flagAfterReading and older dots alone',
  async ({ staleList, flagAfterReading }) => {
    const home = folderWorkspaceKey('bot-home')
    const chatA = makeStructuredChatTab({ id: 'tab-a', worktreeId: home, entityId: 'chat-a' })
    const chatB = makeStructuredChatTab({ id: 'tab-b', worktreeId: home, entityId: 'chat-b' })
    const rowBeforeRaise = makeFolderWorkspace({ id: 'bot-home' })
    let hostRow = rowBeforeRaise
    vi.stubGlobal('api', {
      notifications: { dismiss: async () => {} },
      folderWorkspaces: {
        update: async ({ updates }: { updates: object }) => (hostRow = { ...hostRow, ...updates })
      }
    })
    const { updateFolderWorkspace } = useAppStore.getState()
    const saves: Promise<boolean>[] = []
    useAppStore.setState({
      updateFolderWorkspace: (...args) => {
        const save = updateFolderWorkspace(...args)
        saves.push(save)
        return save
      },
      activeWorktreeId: 'repo::/elsewhere',
      unifiedTabsByWorktree: { [home]: [chatA, chatB] },
      folderWorkspaces: [hostRow]
    })
    finishes(home, 'chat-a')
    await Promise.all(saves)
    if (!staleList) {
      hostRow = { ...hostRow, isUnread: false }
    }
    useAppStore.setState({ folderWorkspaces: [staleList ? rowBeforeRaise : hostRow] })
    finishes(home, 'chat-b')
    await Promise.all(saves)
    expect(hostRow.isUnread).toBe(true)

    useAppStore.setState({ activeWorktreeId: home, activeWorkspaceExecutionHostId: 'local' })
    arrivesOn(home, chatB.id, 'chat-b')

    expect(useAppStore.getState().folderWorkspaces[0]?.isUnread).toBe(flagAfterReading)
    await Promise.all(saves)
    expect(hostRow.isUnread).toBe(flagAfterReading)
    expect(Object.keys(useAppStore.getState().unreadAgentCompletionPanes)).toEqual([
      chatPaneKey('chat-a')
    ])
  }
)

it('keeps the flag for an unread chat after this window opens its paired worktree', async () => {
  const id = 'repo::/srv/wt'
  const hostId = 'runtime:env-1'
  let hostUnread = false
  const row = () =>
    makeWorktree({ id, repoId: 'repo', path: '/srv/wt', hostId, isUnread: hostUnread })
  vi.stubGlobal('api', {
    notifications: { dismiss: async () => {} },
    runtimeEnvironments: {
      call: async (args: { method: string; params?: { isUnread?: boolean } }) => {
        const { method, params } = args
        if (method === 'worktree.activate') {
          hostUnread = false
        }
        if (method === 'worktree.set') {
          hostUnread = params?.isUnread ?? hostUnread
        }
        return (
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? {
            id: method,
            ok: true,
            result: {},
            _meta: { runtimeId: 'remote-runtime' }
          }
        )
      }
    }
  })
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    repos: [
      {
        id: 'repo',
        path: '/srv/wt',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: hostId
      }
    ],
    unifiedTabsByWorktree: {
      [id]: [
        makeStructuredChatTab({ id: 'tab-a', worktreeId: id, entityId: 'chat-a' }),
        makeStructuredChatTab({ id: 'tab-b', worktreeId: id, entityId: 'chat-b' })
      ]
    },
    worktreesByRepo: { repo: [row()] }
  })
  const raiseSaved = () =>
    new Promise<void>((resolve) => {
      const stop = useAppStore.subscribe((state) => {
        if (typeof state.workspaceUnreadRaisedByMarkers[`${hostId}|${id}`] === 'object') {
          stop()
          resolve()
        }
      })
    })

  const saved = raiseSaved()
  finishes(id, 'chat-a')
  finishes(id, 'chat-b')
  await saved
  useAppStore.setState({ activeWorktreeId: id, activeWorkspaceExecutionHostId: hostId })
  arrivesOn(id, 'tab-b', 'chat-b')
  expect(await activateWebRuntimeSessionWorktree({ worktreeId: id, environmentId: 'env-1' })).toBe(
    true
  )
  expect(hostUnread).toBe(false)
  useAppStore.setState({ worktreesByRepo: { repo: [row()] } })

  const savedAgain = raiseSaved()
  finishes(id, 'chat-b')
  await savedAgain
  arrivesOn(id, 'tab-b', 'chat-b')

  expect(useAppStore.getState().worktreesByRepo.repo[0].isUnread).toBe(true)
  expect(hostUnread).toBe(true)
})
