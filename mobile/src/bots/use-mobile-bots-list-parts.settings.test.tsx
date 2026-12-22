import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOTS_ITEMS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import type { WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { hostBotTakesSettings, type HostBotListing } from './host-bot-listing'
import type { MobileBotGroupEditor } from './use-mobile-bot-group-editor'

// The computer screen's part: which bot rows it hands a "…" opener.
vi.mock('../worktree/execution-hosts/execution-host-scoped-rpc-client', () => ({
  rpcClientForExecutionHost: () => null
}))
vi.mock('../worktree/execution-hosts/server-host-health', () => ({
  serverHostDesktopReach: () => null,
  serverHostHealth: () => 'connected',
  serverHostHealthLabel: () => null
}))
vi.mock('../worktree/execution-hosts/worktree-host-health', () => ({
  getHostHealthBadgeLabel: () => undefined
}))
vi.mock('./MobileBotsSectionHeader', () => ({
  MobileBotsListEnd: 'MobileBotsListEnd',
  MobileBotsPausedHeader: 'MobileBotsPausedHeader',
  MobileBotsSectionHeader: 'MobileBotsSectionHeader',
  MobileBotsShowMore: 'MobileBotsShowMore'
}))
vi.mock('./host-bots-read', () => ({ ensureBotHomeChat: vi.fn() }))
vi.mock('./MobileBotHomeRow', () => ({ MobileBotGroupRow: 'MobileBotGroupRow' }))
vi.mock('./MobileBotChatRows', () => ({
  MobileBotChatPaging: 'MobileBotChatPaging',
  MobileBotChatRow: 'MobileBotChatRow'
}))

const { useMobileBotsListParts } = await import('./use-mobile-bots-list-parts')

const SERVER = 'runtime:server' as const

function listed(hostId: string, takesItems: boolean): HostBotListing {
  return {
    kind: 'listed',
    hostId,
    hostLabel: hostId,
    bots: [],
    hideBotCreated: false,
    ...(takesItems ? { takesItems: true as const } : {})
  } as unknown as HostBotListing
}

const botRow = (hostId?: string) =>
  ({
    botFacts: { botId: 'b1', ...(hostId ? { host: { id: hostId, label: 'Server' } } : {}) }
  }) as unknown as WorktreeRowView

function botSettings(bots: readonly HostBotListing[], hostCapabilities: readonly string[]) {
  const controller = {
    newBot: { open: vi.fn() },
    hostId: 'mac-1',
    client: {},
    hostCapabilities,
    bots,
    actions: { openWorktreeSession: vi.fn(), navigationSeqRef: { current: 0 } }
  } as unknown as HostScreenController
  let parts: ReturnType<typeof useMobileBotsListParts> | undefined
  function Harness() {
    parts = useMobileBotsListParts(controller, {} as MobileBotGroupEditor)
    return null
  }
  act(() => {
    create(createElement(Harness))
  })
  return parts!.botSettings
}

describe('computer screen bot row settings', () => {
  it("hands each bot row the settings opener by that row's own computer", () => {
    const settings = botSettings(
      [listed(LOCAL_EXECUTION_HOST_ID, true), listed(SERVER, true)],
      [BOTS_ITEMS_RUNTIME_CAPABILITY]
    )
    expect(settings(botRow())).toBeTypeOf('function')
    expect(settings(botRow(SERVER))).toBeTypeOf('function')
    // Not a bot's row.
    expect(settings({} as WorktreeRowView)).toBeUndefined()
  })

  it("hands none to a bot whose computer can't open its settings, or isn't read yet", () => {
    const settings = botSettings([listed(LOCAL_EXECUTION_HOST_ID, false)], [])
    expect(settings(botRow())).toBeUndefined()
    // Never listed (or only kept from before), so unknown.
    expect(settings(botRow(SERVER))).toBeUndefined()
  })

  it("hands none to a server's bot when this computer can't pass the settings on", () => {
    const listings = [listed(LOCAL_EXECUTION_HOST_ID, true), listed(SERVER, true)]
    const settings = botSettings(listings, [])
    expect(settings(botRow(SERVER))).toBeUndefined()
    // The paired computer's own bots go by its own listing's read.
    expect(hostBotTakesSettings(listings, [], LOCAL_EXECUTION_HOST_ID)).toBe(true)
  })
})
