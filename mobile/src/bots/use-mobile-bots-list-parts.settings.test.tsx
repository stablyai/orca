import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { BOTS_ITEMS_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { BOT_SETTINGS_OPEN_PANE_KEY, botSettingsPaneKey } from './bot-items-page-host'
import { hostBotTakesSettings, type HostBotListing } from './host-bot-listing'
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

// The bots' names and Home Chats as their computer lists them.
const NAMES: Record<string, string> = { b1: 'Scout', b2: 'Pilot', s1: 'Relay' }

function listed(
  hostId: string,
  takesItems: boolean,
  botIds: readonly string[] = [],
  chats: Record<string, string | null> = {}
): HostBotListing {
  return {
    kind: 'listed',
    hostId,
    hostLabel: hostId,
    bots: botIds.map((id) => ({
      id,
      name: NAMES[id] ?? id,
      chatSessionId: id in chats ? chats[id] : `${id}-chat`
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
  const controllerFor = (listings: readonly HostBotListing[], hidden = false) =>
    ({
      hidden,
      newBot: { open: vi.fn() },
      hostId: 'mac-1',
      client: {},
      hostCapabilities,
      bots: listings,
      connectionVerdict: { kind: 'connected' },
      actions: { openWorktreeSession, navigationSeqRef: { current: 0 } }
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
    rerender: (listings: readonly HostBotListing[], hidden = false) =>
      act(() =>
        tree!.update(createElement(Harness, { controller: controllerFor(listings, hidden) }))
      ),
    openWorktreeSession
  }
}

function botSettings(bots: readonly HostBotListing[], hostCapabilities: readonly string[]) {
  return renderParts(bots, hostCapabilities).parts().botSettings
}

const home = (name: string) => ({ worktreeId: `${name}-home`, displayName: name }) as Worktree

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

describe('computer screen bot row long press', () => {
  const both = [listed(LOCAL_EXECUTION_HOST_ID, true, ['b1', 'b2']), listed(SERVER, true, ['s1'])]

  it("shows the list's one menu with the bot's name, whose Settings open that bot's settings", () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    expect(list.sheet().visible).toBe(false)
    const view = botRow(undefined, 'b2')
    act(() => list.parts().botMenu(view)?.(home('Pilot')))
    expect(list.sheet().visible).toBe(true)
    expect(list.sheet().title).toBe('Pilot')
    expect(list.sheet().actions.map((action: { label: string }) => action.label)).toEqual([
      'Settings'
    ])
    act(() => list.sheet().actions[0].onPress())
    // Over its Home Chat, so Back returns there in one step.
    expect(list.openWorktreeSession).toHaveBeenCalledWith(
      home('Pilot'),
      botSettingsPaneKey(chatPaneKey('b2-chat'))
    )
  })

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

  it('starts Home Chat first when the bot has none yet', () => {
    const list = renderParts(
      [listed(LOCAL_EXECUTION_HOST_ID, true, ['b1'], { b1: null })],
      [BOTS_ITEMS_RUNTIME_CAPABILITY]
    )
    const view = {
      botFacts: { botId: 'b1', line: { chatSessionId: null } }
    } as unknown as WorktreeRowView
    act(() => list.parts().botMenu(view)?.(home('Scout')))
    act(() => list.sheet().actions[0].onPress())
    // No client to start it on here, so it opens on the settings key alone.
    expect(list.openWorktreeSession).toHaveBeenCalledWith(home('Scout'), BOT_SETTINGS_OPEN_PANE_KEY)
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

  it("hands a bot row the same long press each time the list draws, so the row doesn't redraw", () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    const first = list.parts().botMenu(botRow(undefined, 'b2'))
    expect(first).toBeTypeOf('function')
    expect(list.parts().botMenu(botRow(undefined, 'b2'))).toBe(first)
    list.rerender([
      listed(LOCAL_EXECUTION_HOST_ID, true, ['b1', 'b2']),
      listed(SERVER, true, ['s1'])
    ])
    expect(list.parts().botMenu(botRow(undefined, 'b2'))).toBe(first)
    // Another bot, or the same id on another computer, has its own.
    expect(list.parts().botMenu(botRow(undefined, 'b1'))).not.toBe(first)
    expect(list.parts().botMenu(botRow(SERVER, 'b2'))).not.toBe(first)
  })

  it("reads the bot's name and Home Chat from its computer's list as it is now", () => {
    const list = renderParts(both, [BOTS_ITEMS_RUNTIME_CAPABILITY])
    act(() => list.parts().botMenu(botRow(undefined, 'b2'))?.(home('Pilot')))
    // Renamed, with a new Home Chat, since the row was long-pressed.
    NAMES.b2 = 'Navigator'
    try {
      list.rerender([
        listed(LOCAL_EXECUTION_HOST_ID, true, ['b1', 'b2'], { b2: 'b2-new' }),
        listed(SERVER, true, ['s1'])
      ])
    } finally {
      NAMES.b2 = 'Pilot'
    }
    expect(list.sheet().title).toBe('Navigator')
    act(() => list.sheet().actions[0].onPress())
    expect(list.openWorktreeSession).toHaveBeenCalledWith(
      home('Pilot'),
      botSettingsPaneKey(chatPaneKey('b2-new'))
    )
  })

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
