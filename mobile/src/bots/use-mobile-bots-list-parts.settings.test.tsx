import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { BOTS_ITEMS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { BOT_SETTINGS_OPEN_PANE_KEY, botSettingsPaneKey } from './bot-items-page-host'
import { hostBotTakesSettings, shownHostBotListings, type HostBotListing } from './host-bot-listing'
import type { MobileBotGroupEditor } from './use-mobile-bot-group-editor'

// The computer screen's part: which bot rows it hands a settings opener and a long press menu.
let mockOutage = false
vi.mock('../transport/connection/connection-health', () => ({
  isConnectionOutage: () => mockOutage
}))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('./use-open-bot-home', () => ({ useOpenBotHome: () => () => {} }))
vi.mock('lucide-react-native', () => ({ Settings: 'Settings' }))
vi.mock('../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: 'ActionSheetModal' }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
// No client to start a Home Chat on, but where a test hands one.
let mockRowClient: object | null = null
vi.mock('../worktree/execution-hosts/execution-host-scoped-rpc-client', () => ({
  rpcClientForExecutionHost: () => mockRowClient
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
const { ensureBotHomeChat } = await import('./host-bots-read')

const SERVER = 'runtime:server' as const

// The bots' names as their computer lists them.
const NAMES: Record<string, string> = { b1: 'Scout', b2: 'Pilot', s1: 'Relay' }

function listed(
  hostId: string,
  takesItems: boolean,
  botIds: readonly string[] = []
): HostBotListing {
  return {
    kind: 'listed',
    hostId,
    hostLabel: hostId,
    bots: botIds.map((id) => ({
      id,
      name: NAMES[id] ?? id,
      chatSessionId: `${id}-chat`
    })),
    hideBotCreated: false,
    ...(takesItems ? { takesItems: true as const } : {})
  } as unknown as HostBotListing
}

const botRow = (hostId?: string, botId = 'b1') =>
  ({
    botFacts: {
      botId,
      line: { chatSessionId: `${botId}-chat` },
      ...(hostId ? { host: { id: hostId, label: 'Server' } } : {})
    }
  }) as unknown as WorktreeRowView

/** The computer screen's list parts over `bots`, its menu drawn as the list draws it. */
function renderParts(bots: readonly HostBotListing[], hostCapabilities: readonly string[]) {
  const openWorktreeSession = vi.fn()
  // The screen's one navigation count, as its controller keeps it.
  const navigationSeqRef = { current: 0 }
  const controllerFor = (listings: readonly HostBotListing[], hidden = false, isReadOnly = false) =>
    ({
      hidden,
      isReadOnly,
      newBot: { open: vi.fn() },
      hostId: 'mac-1',
      client: {},
      hostCapabilities,
      bots: listings,
      connectionVerdict: { kind: 'connected' },
      actions: { openWorktreeSession, navigationSeqRef }
    }) as unknown as HostScreenController
  let parts: ReturnType<typeof useMobileBotsListParts> | undefined
  function Harness(props: { controller: HostScreenController }) {
    parts = useMobileBotsListParts(props.controller, {} as MobileBotGroupEditor)
    return parts.botMenuSheet as never
  }
  let tree: ReturnType<typeof create> | undefined
  act(() => {
    tree = create(createElement(Harness, { controller: controllerFor(bots) }))
  })
  return {
    parts: () => parts!,
    sheet: () => tree!.root.findByType('ActionSheetModal' as never).props,
    rerender: (listings: readonly HostBotListing[], hidden = false, isReadOnly = false) =>
      act(() =>
        tree!.update(
          createElement(Harness, { controller: controllerFor(listings, hidden, isReadOnly) })
        )
      ),
    openWorktreeSession,
    navigationSeqRef
  }
}

function botSettings(bots: readonly HostBotListing[], hostCapabilities: readonly string[]) {
  return renderParts(bots, hostCapabilities).parts().botSettings
}

const home = (name: string) => ({ worktreeId: `${name}-home`, displayName: name }) as Worktree

describe('computer screen bot row settings', () => {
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

describe('computer screen bot row long press', () => {
  const both = [listed(LOCAL_EXECUTION_HOST_ID, true, ['b1', 'b2']), listed(SERVER, true, ['s1'])]

  it("opens a server's bot on that server", () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(SERVER, 's1'))?.(home('Relay')))
    expect(list.sheet().title).toBe('Relay')
    act(() => list.sheet().actions[0].onPress())
    expect(list.openWorktreeSession).toHaveBeenCalledWith(
      home('Relay'),
      botSettingsPaneKey(chatPaneKey('s1-chat'))
    )
  })

  it("closes, opening nothing, once the bot leaves its computer's list", () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(undefined, 'b2'))?.(home('Pilot')))
    const press = list.sheet().actions[0].onPress
    list.rerender([listed(LOCAL_EXECUTION_HOST_ID, true, ['b1']), listed(SERVER, true, ['s1'])])
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
  })

  it('closes, opening nothing, once its computer drops', () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(SERVER, 's1'))?.(home('Relay')))
    const press = list.sheet().actions[0].onPress
    const down = { ...listed(SERVER, true, ['s1']), offline: 'Disconnected' } as HostBotListing
    list.rerender([both[0]!, down])
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
  })

  it('closes, opening nothing, once the paired computer drops', () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(undefined, 'b1'))?.(home('Scout')))
    const press = list.sheet().actions[0].onPress
    mockOutage = true
    try {
      list.rerender(both)
      expect(list.sheet().visible).toBe(false)
      act(() => press())
      expect(list.openWorktreeSession).not.toHaveBeenCalled()
      // And a long press while it's down offers none.
      expect(list.parts().botMenu(botRow(undefined, 'b1'))).toBeUndefined()
    } finally {
      mockOutage = false
    }
  })

  it('closes, opening nothing, once the paired computer refuses this phone', () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(undefined, 'b1'))?.(home('Scout')))
    expect(list.sheet().visible).toBe(true)
    const press = list.sheet().actions[0].onPress
    list.rerender(both, false, true)
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
  })

  it('opens nothing by screen reader once its server drops or the phone is refused', () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    const view = botRow(SERVER, 's1')
    const action = list.parts().botSettings(view)
    expect(action).toBeTypeOf('function')
    const down = { ...listed(SERVER, true, ['s1']), offline: 'Disconnected' } as HostBotListing
    list.rerender([both[0]!, down])
    expect(list.parts().botSettings(view)).toBeUndefined()
    act(() => action?.(home('Relay'), BOT_SETTINGS_OPEN_PANE_KEY, 's1'))
    list.rerender(both, false, true)
    expect(list.parts().botSettings(view)).toBeUndefined()
    act(() => action?.(home('Relay'), BOT_SETTINGS_OPEN_PANE_KEY, 's1'))
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
  })

  it("offers none where the bot's settings don't open", () => {
    // Its computer doesn't serve them to phones, or this computer can't pass a server's on.
    const older = renderParts([listed(LOCAL_EXECUTION_HOST_ID, false, ['b1'])], [])
    expect(older.parts().botMenu(botRow())).toBeUndefined()
    const unrelayed = renderParts(both, [])
    expect(unrelayed.parts().botMenu(botRow(SERVER, 's1'))).toBeUndefined()
    // Not a bot's row.
    expect(unrelayed.parts().botMenu({} as WorktreeRowView)).toBeUndefined()
  })
})

describe('computer screen bot row long press, as the list is now', () => {
  const both = [listed(LOCAL_EXECUTION_HOST_ID, true, ['b1', 'b2']), listed(SERVER, true, ['s1'])]

  it('closes, opening nothing, once the screen is hidden', () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(undefined, 'b2'))?.(home('Pilot')))
    const press = list.sheet().actions[0].onPress
    list.rerender(both, true)
    expect(list.sheet().visible).toBe(false)
    act(() => press())
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
  })
})

describe('computer screen bot settings over a Home Chat not yet started', () => {
  const unstarted = [
    {
      ...listed(LOCAL_EXECUTION_HOST_ID, true),
      bots: [{ id: 'b1', name: 'Scout', chatSessionId: null }]
    } as unknown as HostBotListing
  ]
  afterEach(() => {
    mockRowClient = null
  })

  /** Picks Settings in the bot's menu; its computer starts the Home Chat, which `land` answers. */
  function pickSettings() {
    let land!: (sessionId: string) => void
    vi.mocked(ensureBotHomeChat).mockReturnValueOnce(
      new Promise((resolve) => {
        land = (sessionId) => resolve({ sessionId, refusal: null })
      })
    )
    mockRowClient = {}
    const list = renderParts(unstarted, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(undefined, 'b1'))?.(home('Scout')))
    act(() => list.sheet().actions[0].onPress())
    return { list, land }
  }

  it('opens the settings over the new Home Chat, once it has started', async () => {
    const { list, land } = pickSettings()
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
    await act(async () => land('b1-new'))
    expect(list.openWorktreeSession).toHaveBeenCalledTimes(1)
    expect(list.openWorktreeSession).toHaveBeenCalledWith(
      home('Scout'),
      botSettingsPaneKey(chatPaneKey('b1-new'))
    )
  })

  it('opens nothing once the screen has moved on before it started', async () => {
    const { list, land } = pickSettings()
    list.navigationSeqRef.current += 1
    await act(async () => land('b1-new'))
    expect(list.openWorktreeSession).not.toHaveBeenCalled()
  })
})

describe("a server's bots back from dropping", () => {
  const t = ((_key: string, fallback: string) => fallback) as never
  const server = { hostId: SERVER, label: 'Server', relay: 'ready' } as never
  const before = [listed(LOCAL_EXECUTION_HOST_ID, true, ['b1']), listed(SERVER, true, ['s1'])]
  const shown = (live: readonly ExecutionHostId[]) =>
    shownHostBotListings(before, [server], t, {
      confirmedServerHosts: [server],
      liveHostIds: new Set(live)
    })

  it('offer no settings from the listing read before it dropped, until read again', () => {
    const stale = renderParts(shown([LOCAL_EXECUTION_HOST_ID]), [BOTS_ITEMS_RUNTIME_CAPABILITY])
    expect(stale.parts().botSettings(botRow(SERVER, 's1'))).toBeUndefined()
    expect(stale.parts().botMenu(botRow(SERVER, 's1'))).toBeUndefined()
    // Read again on its return, though the listing reads the same.
    const fresh = renderParts(shown([LOCAL_EXECUTION_HOST_ID, SERVER]), [
      BOTS_ITEMS_RUNTIME_CAPABILITY
    ])
    expect(fresh.parts().botSettings(botRow(SERVER, 's1'))).toBeTypeOf('function')
  })
})
