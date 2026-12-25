// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useBots } from '@/lib/bot-catalog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { refreshBotTelegram } from '@/lib/bot-telegram-state'
import { useAppStore } from '@/store'
import type { Bot, BotLarkApp, BotTelegramLink } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import type { ConnectorTelegramBotStatus } from '../../../../../shared/connector-bot-telegram-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { applyBotUpdates, BotUpdate } from '../../../../../shared/rpc-contract/bots-params'
import {
  BotConnectorPageShown,
  BotConnectorRowKey,
  botConnectorRowKey
} from '../connectors/bot-connector-page'
import { BotLarkCard } from '../lark/BotLarkCard'
import { BotTelegramCard } from '../telegram/BotTelegramCard'
import { BotWhoCanAskPage } from './BotWhoCanAskPage'

const LARK_APP: BotLarkApp = {
  appId: 'cli_northstar_001',
  region: 'feishu',
  botName: 'Northstar Triage',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_alex',
  ownerName: 'Alex Rivera'
}

const TELEGRAM_LINK: BotTelegramLink = {
  telegramBotId: 'tg_northstar_01',
  botUsername: 'northstar_triage_bot',
  ownerTelegramUserId: '10001',
  ownerName: 'Alex Rivera',
  ownerUsername: 'arivera'
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-northstar',
    name: 'Northstar Triage',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'northstar-triage',
    folderWorkspaceId: 'fw-northstar',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
    members: [
      { id: 'ou_lin', name: 'Lin Wei', source: 'lark', workspaceId: LARK_APP.appId },
      {
        id: 'tg_jordan',
        name: 'Jordan Lee',
        source: 'telegram',
        workspaceId: TELEGRAM_LINK.telegramBotId
      }
    ],
    slack: null,
    linear: null,
    github: null,
    larkApps: [LARK_APP],
    telegramBots: [TELEGRAM_LINK],
    chatSessionId: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function Harness({ showCards }: { showCards?: boolean }): React.JSX.Element {
  const bot = useBots()[0]
  if (!bot) {
    return <div />
  }
  const larkApp = bot.larkApps?.[0]
  const telegramLink = bot.telegramBots?.[0]
  const larkRowKey = larkApp ? botConnectorRowKey(bot, `lark:${larkApp.appId}`) : null
  const telegramRowKey = telegramLink
    ? botConnectorRowKey(bot, `telegram:${telegramLink.telegramBotId}`)
    : null
  return (
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <div data-testid="who-can-ask-page">
          <BotWhoCanAskPage bot={bot} />
        </div>
        {showCards && larkApp && larkRowKey ? (
          <div data-testid="lark-card">
            <BotConnectorPageShown.Provider value={larkRowKey}>
              <BotConnectorRowKey.Provider value={larkRowKey}>
                <BotLarkCard bot={bot} app={larkApp} />
              </BotConnectorRowKey.Provider>
            </BotConnectorPageShown.Provider>
          </div>
        ) : null}
        {showCards && telegramLink && telegramRowKey ? (
          <div data-testid="telegram-card">
            <BotConnectorPageShown.Provider value={telegramRowKey}>
              <BotConnectorRowKey.Provider value={telegramRowKey}>
                <BotTelegramCard bot={bot} link={telegramLink} />
              </BotConnectorRowKey.Provider>
            </BotConnectorPageShown.Provider>
          </div>
        ) : null}
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

describe('BotWhoCanAskPage with Feishu/Lark and Telegram', () => {
  const originalApi = window.api
  const originalAuth = useAppStore.getState().orcaProfileAuthStatus
  let currentBot: Bot
  let liveLarkApp: ConnectorLarkAppStatus
  let liveTelegramBot: ConnectorTelegramBotStatus

  beforeEach(() => {
    currentBot = makeBot()
    liveLarkApp = {
      ...LARK_APP,
      botId: currentBot.id,
      groupMsgStatus: 'active',
      appEnabled: true,
      wsState: 'connected'
    }
    liveTelegramBot = {
      ...TELEGRAM_LINK,
      botId: currentBot.id,
      pollState: 'connected',
      canReadAllGroupMessages: true
    }
    useAppStore.setState({
      orcaProfileAuthStatus: {
        activeProfileId: 'local',
        configured: true,
        state: 'local',
        persistence: 'none'
      }
    })
    Reflect.set(window, 'api', {
      runtime: {
        call: async ({ method, params }: { method: string; params?: unknown }) => {
          if (method === 'bots.list') {
            return { ok: true, result: { bots: [currentBot], threadReplies: true, webhooks: true } }
          }
          if (method === 'bots.update') {
            const p = BotUpdate.parse(params)
            currentBot = applyBotUpdates(currentBot, p.updates)
            return { ok: true, result: { bot: currentBot } }
          }
          if (method === 'bots.lark.state') {
            return { ok: true, result: { ok: true, value: { apps: [liveLarkApp] } } }
          }
          if (method === 'bots.lark.people') {
            return {
              ok: true,
              result: {
                ok: true,
                value: {
                  people: [
                    { openId: 'ou_lin', name: 'Lin Wei' },
                    { openId: 'ou_mei', name: 'Mei Chen' }
                  ]
                }
              }
            }
          }
          if (method === 'bots.telegram.state') {
            return { ok: true, result: { ok: true, value: { bots: [liveTelegramBot] } } }
          }
          if (method === 'bots.telegram.people') {
            return {
              ok: true,
              result: {
                ok: true,
                value: {
                  people: [
                    { userId: 'tg_jordan', name: 'Jordan Lee', username: 'jlee' },
                    { userId: 'tg_priya', name: 'Priya Nair', username: 'pnair' }
                  ]
                }
              }
            }
          }
          if (method === 'bots.tools.list') {
            return { ok: true, result: { agent: 'claude', own: [], inherited: [] } }
          }
          if (method === 'bots.tools.problems') {
            return { ok: true, result: { problems: {} } }
          }
          return { ok: true, result: { ok: false, error: 'not_modelled' } }
        }
      }
    })
    publishBots([currentBot])
  })

  afterEach(() => {
    cleanup()
    publishBots([])
    useAppStore.setState({ orcaProfileAuthStatus: originalAuth })
    Reflect.set(window, 'api', originalApi)
  })

  it('lists Feishu/Lark and Telegram with the same members as their cards and no Orca sign-in banner when signed out', async () => {
    await refreshBotLark(LOCAL_EXECUTION_HOST_ID)
    await refreshBotTelegram(LOCAL_EXECUTION_HOST_ID)

    render(<Harness showCards />)

    const page = screen.getByTestId('who-can-ask-page')
    const larkCard = screen.getByTestId('lark-card')
    const telegramCard = screen.getByTestId('telegram-card')

    expect(within(page).getByText('Feishu · Northstar Labs')).toBeTruthy()
    expect(within(page).getByText('Telegram · @northstar_triage_bot')).toBeTruthy()
    expect(within(page).getByText('Lin Wei')).toBeTruthy()
    expect(within(larkCard).getByText('Lin Wei')).toBeTruthy()
    expect(within(page).getByText('Jordan Lee')).toBeTruthy()
    expect(within(telegramCard).getByText('Jordan Lee')).toBeTruthy()

    // Signed-out Orca Cloud must not show a false sign-in banner on local connectors.
    expect(screen.queryByText('Access requests need Orca sign-in.')).toBeNull()
  })

  it('disables Add and renders notYet when Lark or Telegram is not ready', async () => {
    liveLarkApp = { ...liveLarkApp, wsState: 'disconnected' }
    liveTelegramBot = { ...liveTelegramBot, pollState: 'disconnected' }
    await refreshBotLark(LOCAL_EXECUTION_HOST_ID)
    await refreshBotTelegram(LOCAL_EXECUTION_HOST_ID)

    render(<Harness />)

    const page = screen.getByTestId('who-can-ask-page')
    expect(
      within(page).getByText('Reconnect Feishu to add people from Northstar Labs.')
    ).toBeTruthy()
    expect(within(page).getByText('Reconnect Telegram to add people.')).toBeTruthy()
    const addButtons = within(page).getAllByRole<HTMLButtonElement>('button', { name: 'Add' })
    expect(addButtons).toHaveLength(2)
    for (const button of addButtons) {
      expect(button.disabled).toBe(true)
    }
  })

  it('updates both the page and connector cards when adding and removing members, and avoids duplicate Feishu label without tenantName', async () => {
    const appWithoutTenant: BotLarkApp = { ...LARK_APP, tenantName: undefined }
    currentBot = makeBot({ larkApps: [appWithoutTenant] })
    liveLarkApp = { ...liveLarkApp, tenantName: undefined }
    publishBots([currentBot])
    await refreshBotLark(LOCAL_EXECUTION_HOST_ID)
    await refreshBotTelegram(LOCAL_EXECUTION_HOST_ID)

    render(<Harness showCards />)

    const page = screen.getByTestId('who-can-ask-page')
    const larkCard = screen.getByTestId('lark-card')
    const telegramCard = screen.getByTestId('telegram-card')

    // Remove Lin Wei from Who can ask page -> card updates too.
    fireEvent.click(within(page).getByRole('button', { name: 'Remove Lin Wei' }))
    await waitFor(() => {
      expect(within(page).queryByText('Lin Wei')).toBeNull()
      expect(within(larkCard).queryByText('Lin Wei')).toBeNull()
    })

    // Add Mei Chen to Feishu from Who can ask page -> confirm avoids "Feishu (Feishu)" and card updates.
    const larkSection = within(page).getByRole('heading', { name: 'Feishu' }).closest('section')
    expect(larkSection).toBeTruthy()
    fireEvent.click(within(larkSection!).getByRole('button', { name: 'Add' }))
    const meiOption = await screen.findByText('Mei Chen')
    fireEvent.click(meiOption)
    fireEvent.click(screen.getByRole('button', { name: /Add 1 person/i }))

    await screen.findByText('Give Mei access to Northstar Triage?')
    expect(screen.queryByText(/Feishu \(Feishu\)/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Give access' }))

    await waitFor(() => {
      expect(within(page).getByText('Mei Chen')).toBeTruthy()
      expect(within(larkCard).getByText('Mei Chen')).toBeTruthy()
    })

    // Remove Jordan Lee from Telegram on the page -> Telegram card updates too.
    fireEvent.click(within(page).getByRole('button', { name: 'Remove Jordan Lee' }))
    await waitFor(() => {
      expect(within(page).queryByText('Jordan Lee')).toBeNull()
      expect(within(telegramCard).queryByText('Jordan Lee')).toBeNull()
    })

    // Add Priya Nair to Telegram from Who can ask page -> Telegram card updates too.
    const telegramSection = within(page)
      .getByRole('heading', { name: 'Telegram · @northstar_triage_bot' })
      .closest('section')
    expect(telegramSection).toBeTruthy()
    fireEvent.click(within(telegramSection!).getByRole('button', { name: 'Add' }))
    const priyaOption = await screen.findByText('Priya Nair')
    fireEvent.click(priyaOption)
    fireEvent.click(screen.getByRole('button', { name: /Add 1 person/i }))

    await screen.findByText('Give Priya access to Northstar Triage?')
    fireEvent.click(screen.getByRole('button', { name: 'Give access' }))

    await waitFor(() => {
      expect(within(page).getByText('Priya Nair')).toBeTruthy()
      expect(within(telegramCard).getByText('Priya Nair')).toBeTruthy()
    })
  })
})
