import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { BOT_SETTINGS_OPEN_PANE_KEY, botSettingsPaneKey } from './bot-items-page-host'
import type { HostBot } from './host-bots-read'

// A row's menu Settings through Home's opener: they land over the bot's Home Chat once the host answers.
const openSession = vi.fn()
const client = {}
vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }))
// Home blurs as another screen comes over it; the test blurs it by hand.
let blurHome: (() => void) | undefined
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return {
    useFocusEffect: (effect: () => (() => void) | undefined) =>
      useEffect(() => {
        blurHome = effect()
        return blurHome
      }, [effect])
  }
})
vi.mock('../session/use-open-mobile-session', () => ({ useOpenMobileSession: () => openSession }))
vi.mock('../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({ getAllClients: () => [{ hostId: 'mac-1', client }] })
}))
vi.mock('../worktree/execution-hosts/execution-host-scoped-rpc-client', () => ({
  scopeRpcClientToExecutionHost: (paired: unknown) => paired
}))
vi.mock('../i18n/mobile-i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('../i18n/ui-intl-locale', () => ({ getUiIntlLocale: () => 'en' }))
vi.mock('./bot-link-copy', () => ({ botLinkUnreachableLine: () => 'unreachable' }))
vi.mock('./items/bot-item-number-open', () => ({ readBotItemNumberTarget: vi.fn() }))
vi.mock('../session/mobile-session-item-target', () => ({
  mobileSessionAccessTarget: (requestId: string) => requestId,
  mobileSessionItemsListTarget: () => 'items'
}))
vi.mock('./host-bots-read', () => ({
  botHomeWorktreeId: (bot: HostBot) => `folder:${bot.folderWorkspaceId}`,
  ensureBotHomeChat: vi.fn()
}))

const { ensureBotHomeChat } = await import('./host-bots-read')
const { useOpenBotHome } = await import('./use-open-bot-home')
const { useOpenBotHomeWhileShown, useStillShown } = await import('../home/use-still-shown')

const place = { pairedHostId: 'mac-1', executionHost: LOCAL_EXECUTION_HOST_ID } as const
const bot = { id: 'b1', name: 'Scout', folderWorkspaceId: 'scout' } as HostBot
const other = { id: 'b2', name: 'Pilot', folderWorkspaceId: 'pilot' } as HostBot

type Answer = (sessionId: string | null) => void
/** Each Home Chat ask the host hasn't answered yet, in order. */
let waiting: { options: unknown; answer: Answer }[] = []

/** Two openers, as Home's bot rows and Feed's asks each hold their own, and Home's shown check. */
function openers() {
  let home: ReturnType<typeof useOpenBotHome> | undefined
  let feed: ReturnType<typeof useOpenBotHome> | undefined
  let stillShown: ReturnType<typeof useStillShown> | undefined
  function Harness() {
    home = useOpenBotHome({ standalone: true })
    feed = useOpenBotHome({ standalone: true })
    stillShown = useStillShown()
    return null
  }
  act(() => {
    create(createElement(Harness))
  })
  return { home: home!, feed: feed!, stillShown: stillShown! }
}

const openedPane = (call = 0) =>
  (openSession.mock.calls[call]?.[0] as { worktreeId: string; paneKey?: string } | undefined) ??
  null

beforeEach(() => {
  openSession.mockReset()
  waiting = []
  vi.mocked(ensureBotHomeChat).mockReset()
  vi.mocked(ensureBotHomeChat).mockImplementation(
    (_client, _botId, options) =>
      new Promise((resolve) => {
        waiting.push({ options, answer: (sessionId) => resolve({ sessionId, refusal: null }) })
      })
  )
})

describe("Home's bot row settings", () => {
  it("opens the bot's settings over its Home Chat", async () => {
    const { home } = openers()
    home(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY })
    expect(openSession).not.toHaveBeenCalled()
    await act(async () => waiting[0]!.answer('s1'))
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(openedPane()).toMatchObject({
      worktreeId: 'folder:scout',
      paneKey: botSettingsPaneKey(chatPaneKey('s1'))
    })
  })

  it('drops a late answer once something else opened, from any opener', async () => {
    const { home, feed } = openers()
    home(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY })
    // A Feed ask opens another bot's item while the host is still starting Home Chat.
    feed(place, other, { paneKey: 'item:1', itemOnly: true })
    expect(openedPane()).toMatchObject({ worktreeId: 'folder:pilot', paneKey: 'item:1' })
    await act(async () => waiting[0]!.answer('s1'))
    expect(openSession).toHaveBeenCalledTimes(1)
  })

  it('drops a late answer once Home is left or covered', async () => {
    const { home, stillShown } = openers()
    home(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY, current: stillShown() })
    // Another screen comes over Home while the host is still starting Home Chat.
    act(() => blurHome!())
    await act(async () => waiting[0]!.answer('s1'))
    expect(openSession).not.toHaveBeenCalled()
  })

  it('ends at once on a dropped connection, opening the settings without the chat', async () => {
    const { home } = openers()
    // A disconnected computer answers only an ask that fails rather than waits.
    vi.mocked(ensureBotHomeChat).mockImplementation((_client, _botId, options) =>
      options?.failWhenDisconnected
        ? Promise.resolve({ sessionId: null, refusal: null })
        : new Promise(() => {})
    )
    await act(async () => home(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY }))
    expect(openedPane()).toMatchObject({
      worktreeId: 'folder:scout',
      paneKey: BOT_SETTINGS_OPEN_PANE_KEY
    })
  })

  it('leaves a plain open waiting for the connection, as before', async () => {
    const { home } = openers()
    home(place, bot)
    expect(waiting[0]!.options).toBeUndefined()
    await act(async () => waiting[0]!.answer('s1'))
    expect(openedPane()).toMatchObject({ paneKey: chatPaneKey('s1') })
  })
})

describe("Home's opener while Home shows", () => {
  function whileShown() {
    let open: ReturnType<typeof useOpenBotHomeWhileShown> | undefined
    function Harness() {
      open = useOpenBotHomeWhileShown()
      return null
    }
    act(() => {
      create(createElement(Harness))
    })
    return open!
  }

  it("keeps the caller's own check beside Home's", async () => {
    const open = whileShown()
    let current = true
    open(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY, current: () => current })
    // The caller's open no longer holds by the time the host answers, though Home still shows.
    current = false
    await act(async () => waiting[0]!.answer('s1'))
    expect(openSession).not.toHaveBeenCalled()
  })

  it("opens while both hold, and drops a late answer once Home is covered, whatever the caller's check", async () => {
    const open = whileShown()
    open(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY, current: () => true })
    await act(async () => waiting[0]!.answer('s1'))
    expect(openSession).toHaveBeenCalledTimes(1)
    open(place, bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY, current: () => true })
    act(() => blurHome!())
    await act(async () => waiting[1]!.answer('s1'))
    expect(openSession).toHaveBeenCalledTimes(1)
  })
})
