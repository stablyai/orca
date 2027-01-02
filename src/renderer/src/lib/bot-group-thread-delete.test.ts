// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botGroupDeleteThreadErrorMessage } from '@/components/bots/core/bot-presentation'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { deleteBotGroupThread } from './bot-group-catalog'
import { publishBotGroups, readBotGroups } from './bot-group-catalog-snapshot'
import { setWindowOwnershipSnapshot } from './workspace/ownership/window-ownership-client'

const HOST = LOCAL_EXECUTION_HOST_ID
const FOLDER_ID = 'group-home-del'
const WS = folderWorkspaceKey(FOLDER_ID)
const THREAD_1 = 'bot-group-thread-1'
const THREAD_2 = 'bot-group-thread-2'

const INITIAL_GROUP: BotGroup = {
  id: 'group-del',
  name: 'Ops Crew',
  hostId: HOST,
  revision: 1,
  createdAt: 1,
  folder: 'group-ops',
  folderWorkspaceId: FOLDER_ID,
  replyMode: { kind: 'all' },
  members: [{ botId: 'bot-1', sessionId: 'bot-group-member-main' }],
  threads: [
    {
      id: THREAD_1,
      createdAt: 2,
      title: 'Deploy checks',
      members: [{ botId: 'bot-1', sessionId: 'bot-group-member-t1' }]
    },
    {
      id: THREAD_2,
      createdAt: 3,
      title: 'Release notes',
      members: [{ botId: 'bot-1', sessionId: 'bot-group-member-t2' }]
    }
  ]
}

const AFTER_DELETE: BotGroup = {
  ...INITIAL_GROUP,
  threads: INITIAL_GROUP.threads!.slice(1)
}

function setupRuntime(
  onCall: (method: string, params: unknown) => unknown,
  onLayoutApply: (params: unknown) => unknown = handleLayoutApply
) {
  Object.assign(window, {
    api: {
      ownership: {
        windowKey: 'main',
        windowKind: 'main',
        select: vi.fn(async () => ({ ok: true })),
        openBot: vi.fn(async () => ({ ok: true }))
      },
      runtime: {
        call: async ({ method, params }: { method: string; params: unknown }) => ({
          id: 'rpc',
          ok: true,
          result:
            method === 'layout.apply' ? await onLayoutApply(params) : await onCall(method, params)
        })
      }
    }
  })
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  useAppStore.setState({
    workspaceSessionReady: true,
    terminalStartupRestorationReady: true,
    activeView: 'terminal',
    activeWorktreeId: WS,
    activeWorkspaceKey: null,
    fetchFolderWorkspaces: async () => {},
    folderWorkspaces: [makeFolderWorkspace({ id: FOLDER_ID, name: 'Ops Crew' })],
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {}
  })
  publishBotGroups([INITIAL_GROUP], HOST)
}

function handleLayoutApply(params: unknown): unknown {
  const command = (
    params as {
      command?: { type?: string; workspace?: string; tabId?: string; botGroupId?: string }
    }
  )?.command
  if (command?.type === 'openRoomTab' && command.tabId && command.botGroupId && command.workspace) {
    const tab = useAppStore.getState().createUnifiedTab(command.workspace, 'room', {
      id: command.tabId,
      entityId: command.botGroupId,
      executionHostId: HOST,
      label: INITIAL_GROUP.name
    })
    return { ok: true, result: { tabId: tab.id } }
  }
  return { ok: false, code: 'workspace_not_found' }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  publishBotGroups([], HOST)
})

describe('deleteBotGroupThread (renderer catalog & tab cleanup)', () => {
  it('deletes an active thread tab, leaves the main room tab open, and refreshes groups', async () => {
    const rpcCalls: { method: string; params: unknown }[] = []
    setupRuntime((method, params) => {
      rpcCalls.push({ method, params })
      if (method === 'bots.groups.deleteThread') {
        return { group: AFTER_DELETE }
      }
      if (method === 'bots.groups.list') {
        return { groups: [AFTER_DELETE] }
      }
      return {}
    })

    const state = useAppStore.getState()
    const mainTab = state.createUnifiedTab(WS, 'room', {
      entityId: INITIAL_GROUP.id,
      executionHostId: HOST,
      label: INITIAL_GROUP.name
    })
    const threadTab = state.createUnifiedTab(WS, 'room', {
      entityId: THREAD_1,
      executionHostId: HOST,
      label: 'Deploy checks'
    })
    state.activateTab(threadTab.id, { worktreeId: WS })

    const updated = await deleteBotGroupThread(INITIAL_GROUP, THREAD_1)
    await new Promise((resolve) => afterPendingTab(threadTab.id, resolve))
    expect(updated.threads?.map((t) => t.id)).toEqual([THREAD_2])
    expect(rpcCalls[0]).toEqual({
      method: 'bots.groups.deleteThread',
      params: { groupId: INITIAL_GROUP.id, threadId: THREAD_1 }
    })

    const remaining = useAppStore.getState().unifiedTabsByWorktree[WS] ?? []
    expect(remaining.map((tab) => tab.entityId)).toEqual([INITIAL_GROUP.id])
    expect(remaining[0]?.id).toBe(mainTab.id)
    expect(readBotGroups()[0]?.threads?.map((t) => t.id)).toEqual([THREAD_2])
  })

  it('opens the main group room when the deleted thread was the active and sole open tab', async () => {
    setupRuntime((method) => {
      if (method === 'bots.groups.deleteThread') {
        return { group: AFTER_DELETE }
      }
      if (method === 'bots.groups.list') {
        return { groups: [AFTER_DELETE] }
      }
      return {}
    })

    const state = useAppStore.getState()
    const threadTab = state.createUnifiedTab(WS, 'room', {
      entityId: THREAD_1,
      executionHostId: HOST,
      label: 'Deploy checks'
    })
    state.activateTab(threadTab.id, { worktreeId: WS })

    await deleteBotGroupThread(INITIAL_GROUP, THREAD_1)
    await new Promise((resolve) => afterPendingTab(threadTab.id, resolve))

    const remaining = useAppStore.getState().unifiedTabsByWorktree[WS] ?? []
    expect(remaining.map((tab) => tab.entityId)).toEqual([INITIAL_GROUP.id])
  })

  it('closes an inactive thread tab without disturbing the active main room', async () => {
    setupRuntime((method) => {
      if (method === 'bots.groups.deleteThread') {
        return { group: AFTER_DELETE }
      }
      if (method === 'bots.groups.list') {
        return { groups: [AFTER_DELETE] }
      }
      return {}
    })

    const state = useAppStore.getState()
    const mainTab = state.createUnifiedTab(WS, 'room', {
      entityId: INITIAL_GROUP.id,
      executionHostId: HOST,
      label: INITIAL_GROUP.name
    })
    const threadTab = state.createUnifiedTab(WS, 'room', {
      entityId: THREAD_1,
      executionHostId: HOST,
      label: 'Deploy checks'
    })
    state.activateTab(mainTab.id, { worktreeId: WS })

    await deleteBotGroupThread(INITIAL_GROUP, THREAD_1)
    await new Promise((resolve) => afterPendingTab(threadTab.id, resolve))

    const remaining = useAppStore.getState().unifiedTabsByWorktree[WS] ?? []
    expect(remaining.map((tab) => tab.entityId)).toEqual([INITIAL_GROUP.id])
  })

  it('preserves user navigation when the user switches workspaces while deletion is in flight', async () => {
    const openRoomCalls: unknown[] = []
    let finishDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => {
      finishDelete = resolve
    })
    setupRuntime(
      async (method) => {
        if (method === 'bots.groups.deleteThread') {
          await deleteGate
          return { group: AFTER_DELETE }
        }
        if (method === 'bots.groups.list') {
          return { groups: [AFTER_DELETE] }
        }
        return {}
      },
      (params) => {
        const command = (params as { command?: { type?: string } } | undefined)?.command
        if (command?.type === 'openRoomTab') {
          openRoomCalls.push(params)
        }
        return handleLayoutApply(params)
      }
    )

    const state = useAppStore.getState()
    const threadTab = state.createUnifiedTab(WS, 'room', {
      entityId: THREAD_1,
      executionHostId: HOST,
      label: 'Deploy checks'
    })
    state.activateTab(threadTab.id, { worktreeId: WS })

    const otherWs = folderWorkspaceKey('other-workspace')
    const deletion = deleteBotGroupThread(INITIAL_GROUP, THREAD_1)
    // User switches to another workspace before the delete RPC completes.
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: otherWs,
      activeWorkspaceKey: otherWs
    })
    finishDelete()
    await deletion
    await new Promise((resolve) => afterPendingTab(threadTab.id, resolve))

    expect(useAppStore.getState().activeWorktreeId).toBe(otherWs)
    expect(openRoomCalls).toEqual([])
    expect(useAppStore.getState().unifiedTabsByWorktree[WS] ?? []).toEqual([])
  })

  it('surfaces main-room navigation failure via toast separately from successful thread deletion', async () => {
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-id')
    setupRuntime(
      (method) => {
        if (method === 'bots.groups.deleteThread') {
          return { group: AFTER_DELETE }
        }
        if (method === 'bots.groups.list') {
          return { groups: [AFTER_DELETE] }
        }
        return {}
      },
      () => ({ ok: false, code: 'workspace_not_found' })
    )

    const state = useAppStore.getState()
    const threadTab = state.createUnifiedTab(WS, 'room', {
      entityId: THREAD_1,
      executionHostId: HOST,
      label: 'Deploy checks'
    })
    state.activateTab(threadTab.id, { worktreeId: WS })

    const updated = await deleteBotGroupThread(INITIAL_GROUP, THREAD_1)
    await new Promise((resolve) => afterPendingTab(threadTab.id, resolve))
    expect(updated.threads?.map((t) => t.id)).toEqual([THREAD_2])
    expect(toastErrorSpy).toHaveBeenCalledWith('Thread deleted, but Orca couldn’t open Ops Crew.')
    expect(useAppStore.getState().unifiedTabsByWorktree[WS] ?? []).toEqual([])
  })

  it('translates older host method_not_found and WSL relay refusals into host-update guidance', () => {
    const remoteEnv = 'work-mac'
    const pairedWinEnv = 'win-box'
    const relayedWsl = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: pairedWinEnv,
      hostEnvironmentId: 'ubuntu'
    })
    useAppStore.setState({
      runtimeEnvironments: [
        {
          id: remoteEnv,
          name: 'Work Mac',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: remoteEnv
        },
        {
          id: pairedWinEnv,
          name: 'Windows PC',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: pairedWinEnv
        },
        {
          id: relayedWsl,
          name: 'Ubuntu (WSL)',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [],
          preferredEndpointId: relayedWsl
        }
      ]
    })

    const missingMethod = new RuntimeRpcCallError(
      {
        id: '1',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method bots.groups.deleteThread' }
      },
      { kind: 'environment', environmentId: remoteEnv }
    )
    expect(botGroupDeleteThreadErrorMessage(missingMethod)).toBe(
      'Update Orca on Work Mac to delete threads.'
    )

    const wslGuestMissing = new RuntimeRpcCallError(
      {
        id: '1b',
        ok: false,
        error: { code: 'method_not_found', message: 'Unknown method bots.groups.deleteThread' }
      },
      { kind: 'environment', environmentId: relayedWsl }
    )
    expect(botGroupDeleteThreadErrorMessage(wslGuestMissing)).toBe(
      'Update Orca on Ubuntu (WSL) to delete threads.'
    )

    const relayMissing = new RuntimeRpcCallError(
      {
        id: '2',
        ok: false,
        error: {
          code: 'forbidden',
          message:
            "Method 'bots.groups.deleteThread' is not served by this computer, so it is not relayed"
        }
      },
      { kind: 'environment', environmentId: relayedWsl }
    )
    expect(botGroupDeleteThreadErrorMessage(relayMissing)).toBe(
      'Update Orca on Windows PC to delete threads.'
    )

    const permissionDenied = new RuntimeRpcCallError(
      {
        id: '3',
        ok: false,
        error: {
          code: 'forbidden',
          message: 'Use the group chat as its human owner.'
        }
      },
      {
        kind: 'environment',
        environmentId: toRuntimeExecutionHostId(remoteEnv).slice('runtime:'.length)
      }
    )
    expect(botGroupDeleteThreadErrorMessage(permissionDenied)).toBe(
      'Use the group chat as its human owner.'
    )
  })
})
