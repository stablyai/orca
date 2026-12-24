// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups, retainListedBotGroupHosts } from '@/lib/bot-group-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { openMovedInBotGroupOnce } from './open-moved-in-bot-group'

const initialStore = useAppStore.getState()

function makeGroup(
  id: string,
  folderWorkspaceId: string,
  name: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): {
  group: BotGroup
  folder: ReturnType<typeof useAppStore.getState>['folderWorkspaces'][number]
} {
  return {
    group: {
      id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      name,
      revision: 1,
      folder: id,
      folderWorkspaceId,
      createdAt: 1,
      members: [],
      replyMode: { kind: 'all' }
    },
    folder: {
      id: folderWorkspaceId,
      projectGroupId: 'pg-bots',
      name,
      folderPath: `/tmp/${id}`,
      ...(hostId === LOCAL_EXECUTION_HOST_ID ? {} : { executionHostId: hostId }),
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    }
  }
}

describe('openMovedInBotGroupOnce', () => {
  beforeEach(() => {
    useAppStore.setState(initialStore, true)
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ botsEnabled: true }),
      workspaceSessionReady: true,
      unifiedTabsByWorktree: {}
    })
  })

  afterEach(() => {
    setBotHostListing({ hosts: [], updateNeeded: [] })
    retainListedBotGroupHosts()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    useAppStore.setState(initialStore, true)
    vi.unstubAllGlobals()
  })

  it('waits for shown completion so a moved-in group room is selected in front of an open terminal, and never reopens if later closed', async () => {
    const { group, folder } = makeGroup('group-ops', 'fw-group-ops', 'Ops Standup')
    const groupWs = folderWorkspaceKey(folder.id)
    const terminalTab: Tab = {
      id: 'term-1',
      entityId: 'term-1',
      groupId: 'grp-1',
      worktreeId: groupWs,
      contentType: 'terminal',
      label: 'Shell',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const fetchFolderWorkspaces = vi.fn(async () => {})
    let openRoomTabCalls = 0
    let openedRoomTabId: string | null = null
    let resolveLayoutReply!: () => void
    const layoutReplyGate = new Promise<void>((resolve) => {
      resolveLayoutReply = resolve
    })

    useAppStore.setState({
      activeWorktreeId: groupWs,
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [folder],
      unifiedTabsByWorktree: { [groupWs]: [terminalTab] },
      groupsByWorktree: {
        [groupWs]: [
          {
            id: 'grp-1',
            worktreeId: groupWs,
            activeTabId: terminalTab.id,
            tabOrder: [terminalTab.id]
          }
        ]
      },
      activeGroupIdByWorktree: { [groupWs]: 'grp-1' },
      activeTabIdByWorktree: { [groupWs]: terminalTab.id },
      activeTabTypeByWorktree: { [groupWs]: 'terminal' },
      fetchFolderWorkspaces
    })
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    publishBots([], { threadReplies: false, webhooks: undefined })
    vi.stubGlobal('api', {
      ...window.api,
      ownership: { windowKey: 'win-bot-1', windowKind: 'bot' },
      runtime: {
        call: vi.fn(
          async (req: {
            method: string
            params?: {
              command?: { type?: string; tabId?: string; botGroupId?: string; groupId?: string }
            }
          }) => {
            if (req.params?.command?.type === 'openRoomTab' && req.params.command.tabId) {
              openRoomTabCalls += 1
              const tabId = req.params.command.tabId
              openedRoomTabId = tabId
              // Pause the layout-owner reply until after openBotGroupRoom has finished submitting the command.
              await layoutReplyGate
              const roomTab: Tab = {
                id: tabId,
                entityId: group.id,
                groupId: 'grp-1',
                worktreeId: groupWs,
                contentType: 'room',
                label: group.name,
                customLabel: null,
                color: null,
                sortOrder: 1,
                createdAt: 2
              }
              const cur = useAppStore.getState()
              const existingGroup = cur.groupsByWorktree[groupWs]?.[0]
              useAppStore.setState({
                unifiedTabsByWorktree: {
                  ...cur.unifiedTabsByWorktree,
                  [groupWs]: [terminalTab, roomTab]
                },
                groupsByWorktree: {
                  ...cur.groupsByWorktree,
                  [groupWs]: [
                    {
                      ...(existingGroup ?? {
                        id: 'grp-1',
                        worktreeId: groupWs,
                        activeTabId: terminalTab.id,
                        tabOrder: [terminalTab.id]
                      }),
                      tabOrder: [terminalTab.id, tabId]
                    }
                  ]
                }
              })
              return { ok: true, result: { ok: true, result: { tabId } } }
            }
            return { ok: true, result: { ok: true } }
          }
        )
      }
    })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: 'win-bot-1',
            claims: [
              {
                kind: 'bot',
                hostId: LOCAL_EXECUTION_HOST_ID,
                homeWorkspaceKey: groupWs,
                botId: group.id
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, groupWs)]: 'win-bot-1'
        },
        // A terminal in its own window is not the group chat.
        splitByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, groupWs)]: [
            { windowKey: 'win-tab-1', tabIds: ['term-2'] }
          ]
        }
      },
      { hydrated: true }
    )

    // Group catalog lands shortly after move-in (as in a newly opened bot window).
    openMovedInBotGroupOnce(groupWs, LOCAL_EXECUTION_HOST_ID)
    publishBotGroups([group])
    await vi.waitFor(() => expect(openRoomTabCalls).toBe(1))
    // Flush microtasks before delivering the layout reply: with default 'submitted' completion, cleanup would already have aborted here.
    await Promise.resolve()
    await Promise.resolve()
    resolveLayoutReply()

    // Must wait for layout-owner reply so showRoomTab actually selects the room tab in front of the terminal.
    await vi.waitFor(() => {
      expect(openedRoomTabId).not.toBeNull()
      const s = useAppStore.getState()
      expect(s.groupsByWorktree[groupWs]?.[0]?.activeTabId).toBe(openedRoomTabId)
      expect(selectActiveTabForWorktree(s, groupWs)?.id).toBe(openedRoomTabId)
      expect(s.activeTabTypeByWorktree[groupWs]).toBe('agent-session')
    })
    expect(openRoomTabCalls).toBe(1)
    expect(fetchFolderWorkspaces).toHaveBeenCalledTimes(1)

    // Closing the room tab later while keeping the terminal tab open must never reopen the room.
    useAppStore.setState({
      unifiedTabsByWorktree: { [groupWs]: [terminalTab] },
      groupsByWorktree: {
        [groupWs]: [
          {
            id: 'grp-1',
            worktreeId: groupWs,
            activeTabId: terminalTab.id,
            tabOrder: [terminalTab.id]
          }
        ]
      },
      activeTabIdByWorktree: { [groupWs]: terminalTab.id }
    })
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    expect(openRoomTabCalls).toBe(1)
    expect(fetchFolderWorkspaces).toHaveBeenCalledTimes(1)
  })

  /** A paired group that just arrived without a room tab, its folder list still being read. */
  async function arrivingPairedGroup() {
    const remoteHost: ExecutionHostId = 'runtime:paired-env'
    const { group, folder } = makeGroup(
      'group-paired',
      'fw-paired-group',
      'Paired Group',
      remoteHost
    )
    const groupWs = folderWorkspaceKey(folder.id)
    let resolveFetch!: () => void
    const fetchFolderWorkspaces = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFetch = resolve
        })
    )
    useAppStore.setState({
      activeWorktreeId: groupWs,
      activeWorkspaceExecutionHostId: remoteHost,
      folderWorkspaces: [folder],
      unifiedTabsByWorktree: {},
      fetchFolderWorkspaces
    })
    setBotHostListing({ hosts: [{ hostId: remoteHost, state: 'live' }], updateNeeded: [] })
    publishBots([], { threadReplies: false, webhooks: undefined }, remoteHost)
    publishBotGroups([group], remoteHost)
    vi.stubGlobal('api', {
      ...window.api,
      ownership: { windowKey: 'win-bot-1', windowKind: 'bot' }
    })
    setWindowOwnershipSnapshot(
      {
        claims: [
          {
            windowKey: 'win-bot-1',
            claims: [
              {
                kind: 'bot',
                hostId: remoteHost,
                homeWorkspaceKey: groupWs,
                botId: group.id
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(remoteHost, groupWs)]: 'win-bot-1'
        }
      },
      { hydrated: true }
    )

    openMovedInBotGroupOnce(groupWs, remoteHost)
    await vi.waitFor(() => expect(fetchFolderWorkspaces).toHaveBeenCalledTimes(1))
    return { groupWs, resolveFetch }
  }

  it('aborts and does not pull the user back if they switch workspaces before a paired folder fetch finishes', async () => {
    const { groupWs, resolveFetch } = await arrivingPairedGroup()
    const otherWs = folderWorkspaceKey('fw-other')

    // User switches to another workspace before the paired folder fetch settles.
    useAppStore.setState({ activeWorktreeId: otherWs, activeWorkspaceExecutionHostId: null })
    resolveFetch()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useAppStore.getState().activeWorktreeId).toBe(otherWs)
    expect(useAppStore.getState().unifiedTabsByWorktree[groupWs] ?? []).toHaveLength(0)
  })

  it('adds no original room beside a thread that arrived while it was still reading folders', async () => {
    const { groupWs, resolveFetch } = await arrivingPairedGroup()
    const thread: Tab = {
      id: 'thread-tab',
      entityId: 'thread-1',
      groupId: 'grp-1',
      worktreeId: groupWs,
      contentType: 'room',
      label: 'Thread',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }

    useAppStore.setState({ unifiedTabsByWorktree: { [groupWs]: [thread] } })
    resolveFetch()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useAppStore.getState().unifiedTabsByWorktree[groupWs]).toEqual([thread])
  })
})
