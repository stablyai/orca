import { describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  BOTS_HOME_PIN_RUNTIME_CAPABILITY as V1,
  BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY as V2
} from '../../../../../shared/bot-runtime-capabilities'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { pinRuleOfCapabilities } from '@/lib/bot-host-capability'
import type { RuntimeStatuses } from '../runtime-status/views/runtime-status-subscriptions'
import { createTestStore } from '../../testing/app-store-test-fixture'
import type { TabPinOptions } from './tabs-slice-contract'
import { refusingBotSideChats, sideChatPinRefusedByRule } from './bot-side-chat-pin-rule'

const world = vi.hoisted((): { bots: unknown[]; owner: string | null; routed: boolean } => ({
  bots: [],
  owner: null,
  routed: false
}))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => world.bots }))
vi.mock('@/lib/bots-enabled', () => ({ selectBotsEnabled: () => true }))
vi.mock('@/lib/workspace/ownership/resolve-owner', () => ({
  runtimeEnvironmentIdUnlessTwin: () => world.owner
}))
vi.mock('@/runtime/workspace-layout/server/server-layout-apply', () => ({
  serverLayoutApplyFor: () => (world.routed ? {} : null)
}))

const WS = folderWorkspaceKey('bot-ws')
const PAIRED: ExecutionHostId = 'runtime:paired-env'

function sideChat(hostId: ExecutionHostId, worktreeId: string): Tab {
  return {
    id: 'side',
    entityId: 'side-session',
    groupId: 'g',
    worktreeId,
    contentType: 'agent-session',
    label: 'Side chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    executionHostId: hostId
  }
}

function runtimeStatus(capabilities: RuntimeCapability[]): RuntimeStatus {
  return {
    runtimeId: 'paired-runtime',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities
  }
}

type Pin = {
  hostId?: ExecutionHostId
  capabilities?: RuntimeCapability[]
  owner?: string | null
  routed?: boolean
  opts?: TabPinOptions
}

function pin({
  hostId = PAIRED,
  capabilities = [V1, V2],
  owner = 'paired-env',
  routed = true,
  opts
}: Pin = {}): boolean {
  world.bots = [{ id: 'bot', hostId, chatSessionId: 'home-session', folderWorkspaceId: 'bot-ws' }]
  world.owner = owner
  world.routed = routed
  const store = createTestStore()
  store.setState({ unifiedTabsByWorktree: { [WS]: [sideChat(hostId, WS)] } })
  const statuses: RuntimeStatuses = new Map([
    ['paired-env', { status: runtimeStatus(capabilities), checkedAt: 1 }]
  ])
  const pinTab = vi.fn()
  refusingBotSideChats(store.getState, () => statuses, pinTab)('side', opts)
  return pinTab.mock.calls.length === 1
}

describe('pinRuleOfCapabilities', () => {
  it('reads v2 only alongside v1', () => {
    expect(pinRuleOfCapabilities([])).toBeNull()
    expect(pinRuleOfCapabilities([V1])).toBe('home-only')
    expect(pinRuleOfCapabilities([V1, V2])).toBe('home')
    expect(pinRuleOfCapabilities([V2])).toBeNull()
  })
})

describe('sideChatPinRefusedByRule (the tab menu offers Pin unless it holds)', () => {
  it("offers Pin on a v2 host's page, not on a v1 host's or in a teammate's list", () => {
    const view = personWorkspaceKey({ folderWorkspaceId: 'bot-ws', botId: 'bot', accountId: 'm' })
    expect(sideChatPinRefusedByRule({ worktreeId: WS }, 'home')).toBe(false)
    expect(sideChatPinRefusedByRule({ worktreeId: WS }, 'home-only')).toBe(true)
    expect(sideChatPinRefusedByRule({ worktreeId: WS }, null)).toBe(false)
    expect(sideChatPinRefusedByRule({ worktreeId: view }, 'home')).toBe(true)
  })
})

describe('refusingBotSideChats', () => {
  it("pins a local bot's side chat", () => {
    expect(pin({ hostId: 'local', owner: null, routed: false })).toBe(true)
  })

  it("pins a v2 host's side chat when the pin goes to that host's main", () => {
    expect(pin()).toBe(true)
  })

  it("refuses a v1 host's side chat, which that host refuses", () => {
    expect(pin({ capabilities: [V1] })).toBe(false)
  })

  it('leaves pins to clients on a host with no Home rule', () => {
    expect(pin({ capabilities: [] })).toBe(true)
  })

  it('refuses a pin this window would only draw itself', () => {
    expect(pin({ routed: false })).toBe(false)
    expect(pin({ opts: { layoutOwnerHandled: true } })).toBe(false)
  })

  it("refuses a twin's workspace, whose layout intents go to local main", () => {
    expect(pin({ owner: null })).toBe(false)
    expect(pin({ owner: 'other-env' })).toBe(false)
  })
})

it("refuses a side chat in a teammate's view, which the host serves without a layout", () => {
  const view = personWorkspaceKey({ folderWorkspaceId: 'bot-ws', botId: 'bot', accountId: 'mate' })
  world.bots = [
    {
      id: 'bot',
      hostId: 'local',
      chatSessionId: 'home-session',
      folderWorkspaceId: 'bot-ws',
      shares: [{ kind: 'account', accountId: 'mate', homeSessionId: 'mate-home' }]
    }
  ]
  world.owner = teammateViewOwner(view)
  world.routed = true
  const store = createTestStore()
  store.setState({
    unifiedTabsByWorktree: { [view]: [sideChat(teammateViewHostId(view), view)] }
  })
  const pinTab = vi.fn()
  refusingBotSideChats(store.getState, () => new Map(), pinTab)('side')
  expect(pinTab).not.toHaveBeenCalled()
})
