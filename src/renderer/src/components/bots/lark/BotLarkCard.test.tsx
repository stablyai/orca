// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { updateBot } from '@/lib/bot-catalog'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  BotConnectorPageShown,
  BotConnectorRowKey,
  botConnectorRowKey
} from '../bot-connector-page'
import { BotLarkCard } from './BotLarkCard'

vi.mock('@/lib/bot-catalog', () => ({
  refreshBotHost: vi.fn().mockResolvedValue(undefined),
  updateBot: vi.fn().mockResolvedValue(undefined),
  useBots: () => []
}))

vi.mock('@/lib/connector-setup-open', () => ({
  useConnectorSetupOpen: () => undefined
}))

vi.mock('../use-bot-host-label', () => ({
  useBotHostLabel: () => null,
  useBotComputerLabel: () => "Maya's MacBook"
}))

const APP: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botName: "Maya's agent",
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya',
  ownerName: 'Maya Lin'
}

const BOT: Bot = {
  id: 'bot-maya',
  name: "Maya's agent",
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'maya',
  folderWorkspaceId: 'ws-maya',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  larkApps: [APP],
  chatSessionId: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000
}

describe('BotLarkCard status states and credential update', () => {
  let liveApp: ConnectorLarkAppStatus
  let stateError: string | null = null
  const connectManualSpy = vi.fn()
  const originalApi = window.api

  beforeEach(() => {
    connectManualSpy.mockReset()
    stateError = null
    liveApp = {
      ...APP,
      botId: BOT.id,
      groupMsgStatus: 'active',
      wsState: 'connected'
    }
    Reflect.set(window, 'api', {
      runtime: {
        call: async ({ method, params }: { method: string; params?: unknown }) => {
          if (method === 'bots.lark.state') {
            return stateError
              ? { ok: true, result: { ok: false, error: stateError } }
              : { ok: true, result: { ok: true, value: { apps: [liveApp] } } }
          }
          if (method === 'bots.lark.connectManual') {
            connectManualSpy(params)
            stateError = null
            liveApp = { ...liveApp, wsState: 'connected', wsFailureReason: undefined }
            return { ok: true, result: { ok: true, value: { status: 'connected', app: liveApp } } }
          }
          if (method === 'bots.lark.cancelQr') {
            return { ok: true, result: { ok: true, value: undefined } }
          }
          return { ok: true, result: { ok: true, value: {} } }
        }
      }
    })
  })

  afterEach(() => {
    cleanup()
    Reflect.set(window, 'api', originalApi)
  })

  function renderCard(page: string | null, app: BotLarkApp = APP) {
    const rowKey = botConnectorRowKey(BOT, `lark:${app.appId}`)
    return render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotConnectorPageShown.Provider value={page}>
            <BotConnectorRowKey.Provider value={rowKey}>
              <BotLarkCard bot={BOT} app={app} />
            </BotConnectorRowKey.Provider>
          </BotConnectorPageShown.Provider>
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
  }

  it('shows credentials callout on auth_error, locks App ID and hides region picker in Update credentials, and reconnects', async () => {
    liveApp = { ...liveApp, wsState: 'failed', wsFailureReason: 'auth_error' }
    await refreshBotLark(BOT.hostId)

    const rowKey = botConnectorRowKey(BOT, `lark:${APP.appId}`)
    renderCard(rowKey)

    await screen.findByText(/rejected the saved credentials/i)
    const updateBtn = screen.getByRole('button', { name: 'Update credentials' })
    expect(updateBtn).toBeTruthy()

    const statusHeader = screen.getAllByText('Disconnected')[0]
    expect(statusHeader?.querySelector('.bg-status-warning')).toBeTruthy()

    fireEvent.click(updateBtn)
    await screen.findByRole('heading', { name: 'Update Feishu credentials' })

    // Region picker is hidden and App ID is locked read-only during credential updates.
    expect(screen.queryByRole('radiogroup')).toBeNull()
    const appIdInput = screen.getByLabelText<HTMLInputElement>('App ID')
    expect(appIdInput.value).toBe(APP.appId)
    expect(appIdInput.readOnly).toBe(true)
    fireEvent.change(appIdInput, { target: { value: 'cli_0000000000009999' } })
    expect(appIdInput.value).toBe(APP.appId)

    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_rotated_99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save & reconnect' }))

    await screen.findByRole('heading', { name: "Maya's agent is in Feishu" })
    expect(connectManualSpy).toHaveBeenCalledWith({
      botId: BOT.id,
      region: 'feishu',
      appId: APP.appId,
      appSecret: 'sec_rotated_99',
      replaceAppId: APP.appId
    })
    await waitFor(() => expect(screen.queryByText(/rejected the saved credentials/i)).toBeNull())
  })

  it('shows Disconnected, retrying with no credentials wording or button on non-auth WS failures', async () => {
    liveApp = { ...liveApp, wsState: 'failed', wsFailureReason: 'other' }
    await refreshBotLark(BOT.hostId)

    const rowKey = botConnectorRowKey(BOT, `lark:${APP.appId}`)
    renderCard(rowKey)

    await screen.findByText('Disconnected, retrying')
    expect(screen.queryByText(/rejected the saved credentials/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Update credentials' })).toBeNull()
  })

  it('shows Reconnecting… on both list row and card while retrying and clears on reconnect', async () => {
    liveApp = { ...liveApp, wsState: 'reconnecting' }
    await refreshBotLark(BOT.hostId)

    const rowKey = botConnectorRowKey(BOT, `lark:${APP.appId}`)
    const view = renderCard(null)
    await screen.findByText('Reconnecting…')

    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotConnectorPageShown.Provider value={rowKey}>
            <BotConnectorRowKey.Provider value={rowKey}>
              <BotLarkCard bot={BOT} app={APP} />
            </BotConnectorRowKey.Provider>
          </BotConnectorPageShown.Provider>
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    expect(screen.getByText('Reconnecting…')).toBeTruthy()

    liveApp = { ...liveApp, wsState: 'connected' }
    await refreshBotLark(BOT.hostId)
    await waitFor(() => expect(screen.queryByText('Reconnecting…')).toBeNull())
  })

  it('keeps the header status dot amber like the callout dot on pairing-needed', async () => {
    const unpairedApp: BotLarkApp = { ...APP, ownerOpenId: undefined }
    liveApp = { ...liveApp, ownerOpenId: undefined, pairingCode: '922855', wsState: 'connected' }
    await refreshBotLark(BOT.hostId)

    const rowKey = botConnectorRowKey(BOT, `lark:${unpairedApp.appId}`)
    renderCard(rowKey, unpairedApp)

    await screen.findByText('pair 922855')
    const headerStatus = screen.getAllByText('Pairing needed')[0]
    expect(headerStatus?.querySelector('.bg-status-warning')).toBeTruthy()
  })

  it('shows the unreadable-credentials callout on startup decrypt failure and clears it after re-saving', async () => {
    stateError = 'credentials_unreadable'
    await refreshBotLark(BOT.hostId)

    const rowKey = botConnectorRowKey(BOT, `lark:${APP.appId}`)
    renderCard(rowKey)

    await screen.findByText(/Couldn’t read the saved Feishu credentials on Maya's MacBook/i)
    expect(
      screen.getByText(/Setting it up again replaces saved Feishu apps for all agents here/i)
    ).toBeTruthy()
    const updateBtn = screen.getByRole('button', { name: 'Update credentials' })
    fireEvent.click(updateBtn)

    await screen.findByRole('heading', { name: 'Update Feishu credentials' })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_recovered_1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save & reconnect' }))

    await screen.findByRole('heading', { name: "Maya's agent is in Feishu" })
    await waitFor(() =>
      expect(screen.queryByText(/Couldn’t read the saved Feishu credentials/i)).toBeNull()
    )
  })

  describe('the preferred Feishu/Lark app', () => {
    const APP_B: BotLarkApp = {
      ...APP,
      appId: 'cli_b1b2c3d4e5f60002',
      botName: "Maya's second agent"
    }

    async function openCard(bot: Bot, app: BotLarkApp = APP) {
      const rowKey = botConnectorRowKey(bot, `lark:${app.appId}`)
      const view = render(
        <TooltipProvider>
          <ConfirmationDialogProvider>
            <BotConnectorPageShown.Provider value={rowKey}>
              <BotConnectorRowKey.Provider value={rowKey}>
                <BotLarkCard bot={bot} app={app} defaultOpen />
              </BotConnectorRowKey.Provider>
            </BotConnectorPageShown.Provider>
          </ConfirmationDialogProvider>
        </TooltipProvider>
      )
      await screen.findByTestId('lark-app-identity')
      return view
    }

    it('names this app and offers to make it preferred when the bot has no preference yet', async () => {
      await openCard({ ...BOT, larkApps: [APP, APP_B] })
      // One identity: the app's name, then its full App ID — no repeated tail.
      expect(screen.getByTestId('lark-app-identity').textContent).toBe(
        `This app: Maya's agent · ${APP.appId}`
      )
      expect(screen.getByTestId('lark-preferred-other').textContent).toMatch(/No preferred app yet/)
      fireEvent.click(screen.getByRole('button', { name: 'Make preferred' }))
      await waitFor(() =>
        expect(updateBot).toHaveBeenCalledWith(expect.objectContaining({ id: BOT.id }), {
          preferredLarkAppId: APP.appId
        })
      )
    })

    it('shows the badge and hides the action on the preferred app', async () => {
      await openCard({ ...BOT, larkApps: [APP, APP_B], preferredLarkAppId: APP.appId })
      expect(screen.getByTestId('lark-preferred-badge').textContent).toMatch(/Preferred:/)
      expect(screen.queryByRole('button', { name: 'Make preferred' })).toBeNull()
    })

    it('names the app another preference sends through', async () => {
      await openCard({ ...BOT, larkApps: [APP, APP_B], preferredLarkAppId: APP_B.appId })
      expect(screen.getByTestId('lark-preferred-other').textContent).toContain(
        "Maya's second agent"
      )
      expect(screen.queryByTestId('lark-preferred-badge')).toBeNull()
    })

    it('says the preferred app still needs pairing when the host reports it unpaired', async () => {
      // The host lists the app without an owner: that is the explicit "not paired" state.
      liveApp = { ...liveApp, ownerOpenId: undefined }
      await refreshBotLark(BOT.hostId)
      await openCard({ ...BOT, larkApps: [APP, APP_B], preferredLarkAppId: APP.appId })
      const badge = screen.getByTestId('lark-preferred-badge').textContent ?? ''
      expect(badge).toMatch(/not paired yet/)
      expect(badge).not.toMatch(/go through this app/)
    })

    it('keeps the delivery claim when the host reports the preferred app paired', async () => {
      await refreshBotLark(BOT.hostId)
      await openCard({ ...BOT, larkApps: [APP, APP_B], preferredLarkAppId: APP.appId })
      expect(screen.getByTestId('lark-preferred-badge').textContent).toMatch(/go through this app/)
    })

    it('says a lone app already sends, with nothing to choose', async () => {
      await openCard({ ...BOT, larkApps: [APP] })
      const other = screen.getByTestId('lark-preferred-other').textContent ?? ''
      expect(other).toMatch(/Only one Feishu \/ Lark app is connected/)
      expect(screen.queryByRole('button', { name: 'Make preferred' })).toBeNull()
      expect(screen.queryByTestId('lark-preferred-badge')).toBeNull()
    })

    it('keeps the “choose another” warning when the preferred app is gone and one app remains', async () => {
      await openCard({ ...BOT, larkApps: [APP], preferredLarkAppId: 'cli_cccccccccccccccc' })
      const other = screen.getByTestId('lark-preferred-other').textContent ?? ''
      expect(other).toMatch(/no longer connected/)
      // Not the single-app shortcut: the choice must be made again.
      expect(other).not.toMatch(/Only one Feishu/)
      expect(screen.getByRole('button', { name: 'Make preferred' })).toBeTruthy()
    })

    it('says the preferred app is gone instead of quietly posting through this one', async () => {
      await openCard({
        ...BOT,
        larkApps: [APP],
        preferredLarkAppId: 'cli_cccccccccccccccc'
      })
      const other = screen.getByTestId('lark-preferred-other').textContent ?? ''
      expect(other).toMatch(/no longer connected/)
      expect(other).toContain('cli_cccccccccccccccc')
    })
  })

  it('shows App not enabled warning in list and card for appEnabled: false, and stays quiet for pending_admin', async () => {
    const rowKey = botConnectorRowKey(BOT, `lark:${APP.appId}`)
    liveApp = {
      ...liveApp,
      wsState: 'connected',
      groupMsgStatus: 'pending_admin',
      appEnabled: false
    }
    await refreshBotLark(BOT.hostId)

    const view = renderCard(null)
    expect((await screen.findAllByText('App not enabled')).length).toBeGreaterThanOrEqual(1)

    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotConnectorPageShown.Provider value={rowKey}>
            <BotConnectorRowKey.Provider value={rowKey}>
              <BotLarkCard bot={BOT} app={APP} />
            </BotConnectorRowKey.Provider>
          </BotConnectorPageShown.Provider>
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    const headerStatus = screen.getAllByText('App not enabled')[0]
    expect(headerStatus?.querySelector('.bg-status-warning')).toBeTruthy()
    expect(screen.getByText(/must enable/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy admin approval link' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()

    liveApp = { ...liveApp, groupMsgStatus: 'pending_admin', appEnabled: true }
    await refreshBotLark(BOT.hostId)
    await waitFor(() => expect(screen.queryByText('App not enabled')).toBeNull())
    expect(screen.queryByText(/must enable/i)).toBeNull()
    expect(screen.getByText(/mention again for each follow-up/i)).toBeTruthy()
  })
})
