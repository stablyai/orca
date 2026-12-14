import { describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { refusingBotSideChats } from './bot-side-chat-pin-rule'

const catalog = vi.hoisted((): { bots: unknown[] } => ({ bots: [] }))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => catalog.bots }))
vi.mock('@/lib/bot-host-capability', () => ({ botHomeRuleApplies: () => true }))
vi.mock('@/lib/bots-enabled', () => ({ selectBotsEnabled: () => true }))

const WS = folderWorkspaceKey('bot-ws')

function sideChat(hostId: ExecutionHostId): Tab {
  return {
    id: 'side',
    entityId: 'side-session',
    groupId: 'g',
    worktreeId: WS,
    contentType: 'agent-session',
    label: 'Side chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    executionHostId: hostId
  }
}

function pinOnHost(hostId: ExecutionHostId): ReturnType<typeof vi.fn> {
  catalog.bots = [{ id: 'bot', hostId, chatSessionId: 'home-session', folderWorkspaceId: 'bot-ws' }]
  const store = createTestStore()
  store.setState({ unifiedTabsByWorktree: { [WS]: [sideChat(hostId)] } })
  const pinTab = vi.fn()
  refusingBotSideChats(store.getState, () => new Map(), pinTab)('side')
  return pinTab
}

describe('refusingBotSideChats', () => {
  it("pins a local bot's side chat", () => {
    expect(pinOnHost('local')).toHaveBeenCalledWith('side', undefined)
  })

  it("refuses a side chat held on a paired host, which refuses clients' side-chat pins", () => {
    expect(pinOnHost('runtime:paired-env')).not.toHaveBeenCalled()
  })
})
