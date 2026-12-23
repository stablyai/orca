// Perf contract for #68027: bot rows are memoized, so the computer screen's list hands each bot
// row the same long press (`botMenu`) and screen reader settings action (`botSettings`) on every
// render; a new function each time would redraw every bot row with the list. Making either a new
// function per call, instead of keeping it in its Map, fails the identity checks.
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { BOTS_ITEMS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import type { WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import type { HostBotListing } from './host-bot-listing'
import type { MobileBotGroupEditor } from './use-mobile-bot-group-editor'

vi.mock('../transport/connection/connection-health', () => ({ isConnectionOutage: () => false }))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('./use-open-bot-home', () => ({ useOpenBotHome: () => () => {} }))
vi.mock('lucide-react-native', () => ({ Settings: 'Settings' }))
vi.mock('../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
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

/** Both computers' listings, read anew: new objects every time, the same bots. */
const listings = () =>
  [LOCAL_EXECUTION_HOST_ID, SERVER].map(
    (hostId) =>
      ({
        kind: 'listed',
        hostId,
        hostLabel: hostId,
        bots: ['b1', 'b2'].map((id) => ({ id, name: id, chatSessionId: `${id}-chat` })),
        hideBotCreated: false,
        takesItems: true
      }) as unknown as HostBotListing
  )

const botRow = (botId: string, hostId?: string) =>
  ({
    botFacts: { botId, ...(hostId ? { host: { id: hostId, label: 'Server' } } : {}) }
  }) as unknown as WorktreeRowView

function renderParts() {
  const navigationSeqRef = { current: 0 }
  const controller = () =>
    ({
      hidden: false,
      isReadOnly: false,
      newBot: { open: vi.fn() },
      hostId: 'mac-1',
      client: {},
      hostCapabilities: [BOTS_ITEMS_RUNTIME_CAPABILITY],
      bots: listings(),
      connectionVerdict: { kind: 'connected' },
      actions: { openWorktreeSession: vi.fn(), navigationSeqRef }
    }) as unknown as HostScreenController
  let parts: ReturnType<typeof useMobileBotsListParts> | undefined
  function Harness(props: { controller: HostScreenController }) {
    parts = useMobileBotsListParts(props.controller, {} as MobileBotGroupEditor)
    return parts.botMenuSheet as never
  }
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(createElement(Harness, { controller: controller() }))
  })
  return {
    parts: () => parts!,
    rerender: () => act(() => tree!.update(createElement(Harness, { controller: controller() })))
  }
}

describe('computer screen bot row actions, as the list redraws (#68027)', () => {
  it("hands a bot's row the same long press as the list redraws, and another bot its own", () => {
    const list = renderParts()
    const menu = list.parts().botMenu(botRow('b1'))
    expect(menu).toBeTypeOf('function')
    list.rerender()
    expect(list.parts().botMenu(botRow('b1'))).toBe(menu)
    const others = [list.parts().botMenu(botRow('b2')), list.parts().botMenu(botRow('b1', SERVER))]
    for (const other of others) {
      expect(other).toBeTypeOf('function')
      expect(other).not.toBe(menu)
    }
  })

  it("hands a bot's row the same settings action as the list redraws, and another bot its own", () => {
    const list = renderParts()
    const settings = list.parts().botSettings(botRow('b1'))
    expect(settings).toBeTypeOf('function')
    list.rerender()
    expect(list.parts().botSettings(botRow('b1'))).toBe(settings)
    const others = [
      list.parts().botSettings(botRow('b2')),
      list.parts().botSettings(botRow('b1', SERVER))
    ]
    for (const other of others) {
      expect(other).toBeTypeOf('function')
      expect(other).not.toBe(settings)
    }
  })
})
