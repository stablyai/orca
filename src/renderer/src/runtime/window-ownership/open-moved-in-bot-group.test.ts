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

  it('opens an unopened group once on move-in and never reopens when its last room tab is later closed', async () => {
    const { group, folder } = makeGroup('group-ops', 'fw-group-ops', 'Ops Standup')
    const groupWs = folderWorkspaceKey(folder.id)
    const fetchFolderWorkspaces = vi.fn(async () => {})
    const rpcCalls: { method: string; params: unknown }[] = []
    useAppStore.setState({
      activeWorktreeId: groupWs,
      activeWorkspaceExecutionHostId: null,
      folderWorkspaces: [folder],
      unifiedTabsByWorktree: {},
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
        call: vi.fn(async (req: { method: string; params: unknown }) => {
          rpcCalls.push(req)
          return { ok: true, result: { applied: true } }
        })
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
        }
      },
      { hydrated: true }
    )

    // Group catalog lands shortly after move-in (as in a newly opened bot window).
    openMovedInBotGroupOnce(groupWs, LOCAL_EXECUTION_HOST_ID)
    publishBotGroups([group])
    await vi.waitFor(() => {
      expect(rpcCalls.some((call) => JSON.stringify(call).includes('openRoomTab'))).toBe(true)
    })
    expect(fetchFolderWorkspaces).toHaveBeenCalledTimes(1)
    const openCallsAfterMoveIn = rpcCalls.length

    // Keep another tab open in the group workspace and close its last room tab: must never reopen.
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
    useAppStore.setState({ unifiedTabsByWorktree: { [groupWs]: [terminalTab] } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetchFolderWorkspaces).toHaveBeenCalledTimes(1)
    expect(rpcCalls).toHaveLength(openCallsAfterMoveIn)
  })

  it('aborts and does not pull the user back if they switch workspaces before a paired folder fetch finishes', async () => {
    const remoteHost: ExecutionHostId = 'runtime:paired-env'
    const { group, folder } = makeGroup(
      'group-paired',
      'fw-paired-group',
      'Paired Group',
      remoteHost
    )
    const groupWs = folderWorkspaceKey(folder.id)
    const otherWs = folderWorkspaceKey('fw-other')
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

    // User switches to another workspace before the paired folder fetch settles.
    useAppStore.setState({ activeWorktreeId: otherWs, activeWorkspaceExecutionHostId: null })
    resolveFetch()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useAppStore.getState().activeWorktreeId).toBe(otherWs)
    expect(useAppStore.getState().unifiedTabsByWorktree[groupWs] ?? []).toHaveLength(0)
  })
})
