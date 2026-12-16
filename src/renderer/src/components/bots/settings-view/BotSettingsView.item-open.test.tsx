// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotRef } from '@/lib/bot-hosts'
import {
  hasPendingBotItemOpenRequest,
  openBotItem,
  useBotItemOpenRequest
} from '../items/bot-item-open'
import { type BotSettingsLeaveGuard, useBotSettingsLeaveGuard } from './bot-settings-leave-guard'
import { readBotSettingsPlace, setBotSettingsPlace } from './bot-settings-place'
import { BotSettingsView } from './BotSettingsView'

const guard = vi.hoisted((): { current: BotSettingsLeaveGuard | null } => ({ current: null }))

vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ setRightSidebarTab: () => {}, setRightSidebarOpen: () => {} }) }
}))
vi.mock('../bot-connector-page', () => ({ useResetOtherBotConnectorPage: () => {} }))
vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => false }))
vi.mock('../../settings/bots/use-bot-home-file', () => ({ useBotHome: () => null }))
vi.mock('./BotComputerPage', () => ({ useBotComputerName: () => 'Mac' }))
vi.mock('./use-bot-picture-paste', () => ({ useBotPicturePaste: () => () => {} }))
vi.mock('./BotSettingsRoot', () => ({ BotSettingsRoot: () => null }))
vi.mock('./BotSettingsSubpage', () => ({
  BotSettingsSubpage: () => {
    useBotSettingsLeaveGuard(guard.current)
    return null
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the view reads only these fields with its hooks mocked.
const bot = { id: 'bot-a', hostId: 'local', name: 'Ada' } as Bot
const otherBot: BotRef = { hostId: 'local', id: 'bot-b' }

// The Activity tabs that would take each ask, so none carries over to the next test.
function TakeAsks(): null {
  useBotItemOpenRequest(bot, () => {})
  useBotItemOpenRequest(otherBot, () => {})
  return null
}

function renderPanel(): void {
  render(
    <BotSettingsView
      bot={bot}
      host="panel"
      onExit={() => setBotSettingsPlace('panel', null)}
      onDeleted={() => {}}
    />,
    { wrapper: TooltipProvider }
  )
}

describe('BotSettingsView in the panel when an item opens for its bot', () => {
  beforeEach(() => {
    guard.current = null
    setBotSettingsPlace('panel', { botId: 'bot-a', page: 'memory' })
  })
  afterEach(() => {
    cleanup()
    render(<TakeAsks />)
    cleanup()
  })

  it('leaves so the Activity tab can take the item', async () => {
    renderPanel()
    await act(async () => openBotItem(bot, 'item-1'))
    expect(readBotSettingsPlace('panel')).toBeNull()
  })

  it("asks the open subpage's leave guard and stays when it says no", async () => {
    const ask = vi.fn(async () => false)
    guard.current = ask
    setBotSettingsPlace('panel', { botId: 'bot-a', page: 'soul' })
    renderPanel()
    await act(async () => openBotItem(bot, 'item-2'))
    expect(ask).toHaveBeenCalledTimes(1)
    expect(readBotSettingsPlace('panel')).toEqual({ botId: 'bot-a', page: 'soul' })
  })

  // The sidebar was closed or on another tab: Open shows the panel, whose settings mount with the ask.
  it('leaves for an ask made before it mounted', async () => {
    openBotItem(bot, 'item-before-mount')
    renderPanel()
    await act(async () => {})
    expect(readBotSettingsPlace('panel')).toBeNull()
  })

  it('drops the ask the user declined, so it neither leaves when it shows again nor opens later', async () => {
    guard.current = async () => false
    setBotSettingsPlace('panel', { botId: 'bot-a', page: 'soul' })
    renderPanel()
    await act(async () => openBotItem(bot, 'item-declined'))
    expect(hasPendingBotItemOpenRequest(bot)).toBe(false)
    cleanup()
    guard.current = null
    renderPanel()
    await act(async () => {})
    expect(readBotSettingsPlace('panel')).toEqual({ botId: 'bot-a', page: 'soul' })
  })

  it("stays for another bot's item", async () => {
    renderPanel()
    await act(async () => openBotItem(otherBot, 'item-3'))
    expect(readBotSettingsPlace('panel')).toEqual({ botId: 'bot-a', page: 'memory' })
  })
})
