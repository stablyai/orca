// Regression guard: cross-group Bot Home moves must sync with main or background frames hijack Home.
import { afterEach, expect, it, vi } from 'vitest'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { useAppStore } from '@/store/index'
import { makeStructuredChatTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { installBotHomeTabPlacement } from './bot-home-tab-placement'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const fixture =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const base = await importOriginal<typeof RuntimeRpcCallModule>()
  const client = fixture.runtimeRpcClientWithLayoutApply({ ...base, callRuntimeRpc: vi.fn() })
  return {
    ...client,
    callRuntimeRpc: async (...args: Parameters<typeof client.callRuntimeRpc>) => {
      // Match async Electron IPC so the synchronous test transport does not mutate layout cache mid-flush.
      await Promise.resolve()
      return client.callRuntimeRpc(...args)
    }
  }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/lib/bot-catalog', () => ({
  readBots: () => [{ id: 'bot', hostId: 'local', chatSessionId: 'home', folderWorkspaceId: 'ws1' }],
  readBotsEnabled: () => true,
  subscribeToBotChanges: () => () => {}
}))

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
  layoutApplyTestTransport.reset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('syncs cross-group Home moves with main so background frames keep Home active', async () => {
  const worktreeId = folderWorkspaceKey('ws1')
  const origin = 'group-1'
  const host = 'local'
  const tabOrder = ['home', 'sub']
  const send = (type: string, params: Record<string, unknown>) =>
    layoutApplyTestTransport.call({ command: { type, workspace: worktreeId, ...params } })
  const tabs = tabOrder.map((id) =>
    makeStructuredChatTab({ id, entityId: id, worktreeId, groupId: origin, executionHostId: host })
  )
  const group = makeTabGroup({ id: origin, worktreeId, tabOrder, activeTabId: 'sub' })
  useAppStore.setState({
    workspaceSessionReady: true,
    unifiedTabsByWorktree: { [worktreeId]: tabs },
    groupsByWorktree: { [worktreeId]: [group] }
  })
  const drawn = await drawTabsFromMain(useAppStore)
  cleanups.push(() => drawn.close(), installBotHomeTabPlacement(useAppStore))
  const split = await send('splitGroup', { tabId: 'sub', besideGroupId: origin, direction: 'up' })
  const groupId = split.ok ? (split.result.groupId ?? '') : ''
  await drawn.settle()
  const mainGroups = layoutApplyTestTransport.mainModel?.workspaces[worktreeId]?.groups
  const activeTab = () => useAppStore.getState().groupsByWorktree[worktreeId]?.[0]?.activeTabId
  expect(mainGroups).toEqual([{ id: groupId, tabOrder }])
  expect(activeTab()).toBe('sub')
  useAppStore.getState().activateTab('home', { worktreeId })
  const open = await send('openAgentSessionTab', { sessionId: 'worker', agent: 'claude', groupId })
  await send('closeTabs', { tabIds: [open.ok ? (open.result.tabId ?? '') : ''] })
  await drawn.settle()
  expect(activeTab()).toBe('home')
})

it('shows Home in its new group after closing a focused duplicate that shared its old one', async () => {
  const worktreeId = folderWorkspaceKey('ws1')
  const chat = (id: string, entityId: string, groupId: string) =>
    makeStructuredChatTab({ id, entityId, worktreeId, groupId, executionHostId: 'local' })
  useAppStore.setState({
    workspaceSessionReady: true,
    unifiedTabsByWorktree: {
      [worktreeId]: [
        chat('sub', 'sub', 'top'),
        { ...chat('home', 'home', 'below'), isPinned: true },
        chat('home-copy', 'home', 'below')
      ]
    },
    groupsByWorktree: {
      [worktreeId]: [
        makeTabGroup({ id: 'top', worktreeId, tabOrder: ['sub'], activeTabId: 'sub' }),
        makeTabGroup({
          id: 'below',
          worktreeId,
          tabOrder: ['home', 'home-copy'],
          activeTabId: 'home-copy'
        })
      ]
    },
    layoutByWorktree: {
      [worktreeId]: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', groupId: 'top' },
        second: { type: 'leaf', groupId: 'below' }
      }
    },
    activeGroupIdByWorktree: { [worktreeId]: 'below' }
  })
  const drawn = await drawTabsFromMain(useAppStore)
  cleanups.push(() => drawn.close(), installBotHomeTabPlacement(useAppStore))
  await drawn.settle()
  expect(useAppStore.getState().groupsByWorktree[worktreeId]).toMatchObject([
    { id: 'top', tabOrder: ['home', 'sub'], activeTabId: 'home' }
  ])
})
