// @vitest-environment happy-dom

import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { BotHomeChat } from './BotHomeChat'

const openBotGroupMock = vi.hoisted(() => vi.fn(async () => 'group-ops'))

vi.mock('@/lib/bot-group-catalog', () => ({
  openBotGroup: openBotGroupMock
}))

const GROUP_FOLDER_ID = 'fw-group-ops'
const GROUP_WORKSPACE = folderWorkspaceKey(GROUP_FOLDER_ID)
const GROUP: BotGroup = {
  id: 'group-ops',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Ops Standup',
  revision: 1,
  folder: 'group-ops-standup',
  folderWorkspaceId: GROUP_FOLDER_ID,
  createdAt: 1,
  members: [],
  replyMode: { kind: 'all' }
}

const initialStore = useAppStore.getState()

describe('BotHomeChat group room ensure', () => {
  let unmount: (() => void) | null = null

  beforeEach(() => {
    openBotGroupMock.mockClear()
    useAppStore.setState(initialStore, true)
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ botsEnabled: true }),
      workspaceSessionReady: true,
      unifiedTabsByWorktree: {}
    })
    publishBots([], { threadReplies: false, webhooks: undefined })
    publishBotGroups([GROUP])
    vi.stubGlobal('api', {
      ...window.api,
      ownership: { windowKey: 'win-bot-1', windowKind: 'bot' },
      runtime: {
        ...window.api?.runtime,
        call: vi.fn(async () => ({
          ok: true,
          result: { bots: [], botsEnabled: true, groups: [GROUP] }
        }))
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
                homeWorkspaceKey: GROUP_WORKSPACE,
                botId: GROUP.id
              }
            ]
          }
        ],
        ownerByWorkspace: {
          [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, GROUP_WORKSPACE)]: 'win-bot-1'
        }
      },
      { hydrated: true }
    )
  })

  afterEach(() => {
    unmount?.()
    unmount = null
    publishBotGroups([])
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    useAppStore.setState(initialStore, true)
    vi.unstubAllGlobals()
  })

  it('opens the group conversation when an unopened group workspace mounts in its owning window, and skips once a room tab exists', async () => {
    await act(async () => {
      unmount = render(<BotHomeChat workspaceId={GROUP_WORKSPACE} />).unmount
    })
    expect(openBotGroupMock).toHaveBeenCalledTimes(1)
    expect(openBotGroupMock).toHaveBeenCalledWith(GROUP)

    unmount?.()
    unmount = null
    openBotGroupMock.mockClear()

    // With an existing room tab, mounting BotHomeChat does not reopen the group.
    const existingRoomTab: Tab = {
      id: 'room-tab-1',
      entityId: GROUP.id,
      groupId: 'grp-1',
      worktreeId: GROUP_WORKSPACE,
      contentType: 'room',
      label: GROUP.name,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    useAppStore.setState({ unifiedTabsByWorktree: { [GROUP_WORKSPACE]: [existingRoomTab] } })
    await act(async () => {
      unmount = render(<BotHomeChat workspaceId={GROUP_WORKSPACE} />).unmount
    })
    expect(openBotGroupMock).not.toHaveBeenCalled()
  })
})
