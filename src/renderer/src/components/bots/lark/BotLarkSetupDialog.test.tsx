// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BotLarkSetupDialog } from './BotLarkSetupDialog'

const connectManualMock = vi.fn()
const stateMock = vi.fn()
const completePairingMock = vi.fn()
const startQrMock = vi.fn()
const pollQrMock = vi.fn()
const checkApprovalMock = vi.fn()
const readBotsMock = vi.fn<() => readonly Bot[]>(() => [])
const selectBotComputerLabelMock = vi.fn<(_state: unknown, hostId: string) => string | null>(
  (_state, hostId) => (hostId === LOCAL_EXECUTION_HOST_ID ? null : null)
)

vi.mock('@/lib/bot-lark-calls', () => ({
  botLarkCalls: () => ({
    connectManual: connectManualMock,
    state: stateMock,
    completePairing: completePairingMock,
    startQr: startQrMock,
    pollQr: pollQrMock,
    checkApproval: checkApprovalMock,
    cancelQr: vi.fn().mockResolvedValue({ ok: true, value: undefined })
  })
}))

vi.mock('@/lib/bot-lark-state', () => ({
  refreshBotLark: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/bot-catalog', () => ({
  readBots: () => readBotsMock(),
  refreshBotHost: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/connector-setup-open', () => ({
  useConnectorSetupOpen: () => undefined
}))

vi.mock('../use-bot-host-label', () => ({
  useBotHostLabel: () => null,
  useBotComputerLabel: () => "Maya's MacBook",
  selectBotComputerLabel: (state: unknown, hostId: string) =>
    selectBotComputerLabelMock(state, hostId)
}))

const BOT: Bot = {
  id: 'bot-scout',
  name: 'Scout',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'scout',
  folderWorkspaceId: 'ws-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: false },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000
}

const APP = {
  appId: 'cli_a7c4e91f2b800001',
  region: 'lark' as const,
  botId: 'bot-scout',
  botName: 'Scout',
  ownerOpenId: 'ou_owner_maya',
  wsState: 'connected' as const
}

function renderDialog(open: boolean, onOpenChange = vi.fn()) {
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotLarkSetupDialog bot={BOT} open={open} onOpenChange={onOpenChange} />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

async function openManualAndConnect() {
  fireEvent.click(screen.getByRole('button', { name: 'Set up manually' }))
  fireEvent.change(screen.getByLabelText('App ID'), { target: { value: APP.appId } })
  fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_test_1234' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByText('Finish in Lark')
}

describe('BotLarkSetupDialog manual-finish polling', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    connectManualMock.mockReset()
    stateMock.mockReset()
    completePairingMock.mockReset()
    startQrMock.mockReset()
    pollQrMock.mockReset()
    checkApprovalMock.mockReset()
    readBotsMock.mockReset().mockReturnValue([])
    selectBotComputerLabelMock.mockReset().mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('polls while manual-finish is open, stops when closed, and confirms first message', async () => {
    connectManualMock.mockResolvedValue({ ok: true, value: { status: 'connected', app: APP } })
    stateMock.mockResolvedValue({ ok: true, value: { apps: [APP] } })

    const view = renderDialog(true)
    await openManualAndConnect()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    expect(stateMock.mock.calls.length).toBeGreaterThanOrEqual(1)

    // Closing the dialog stops the visibility-aware poll interval.
    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog bot={BOT} open={false} onOpenChange={vi.fn()} />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    const callsAtClose = stateMock.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })
    expect(stateMock.mock.calls.length).toBe(callsAtClose)

    // Reopening resumes polling on Finish in Lark, switches to Connected on first message, and stops polling.
    stateMock.mockResolvedValue({
      ok: true,
      value: { apps: [{ ...APP, lastInboundMessageAt: Date.now() + 5_000 }] }
    })
    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog bot={BOT} open={true} onOpenChange={vi.fn()} />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    await waitFor(() => expect(screen.getByText('Try it in Lark')).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Scout is in Lark' })).toBeTruthy()
    expect(screen.queryByText('for Scout')).toBeNull()
    const callsAfterFirstMessage = stateMock.mock.calls.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000)
    })
    expect(stateMock.mock.calls.length).toBe(callsAfterFirstMessage)
  })

  it('shows the pairing code inside step 5 and flips once pairing completes', async () => {
    connectManualMock.mockResolvedValue({
      ok: true,
      value: {
        status: 'pairing_needed',
        app: { ...APP, ownerOpenId: undefined },
        pairingCode: '482913'
      }
    })
    completePairingMock.mockResolvedValue({ ok: true, value: { paired: false } })
    stateMock.mockResolvedValue({
      ok: true,
      value: { apps: [{ ...APP, ownerOpenId: undefined, pairingCode: '482913' }] }
    })

    renderDialog(true)
    await openManualAndConnect()
    expect(screen.getByText('pair 482913')).toBeTruthy()

    // Rotated pairing code from bots.lark.state replaces the shown code before pairing completes.
    stateMock.mockResolvedValue({
      ok: true,
      value: { apps: [{ ...APP, ownerOpenId: undefined, pairingCode: '918273' }] }
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    await waitFor(() => expect(screen.getByText('pair 918273')).toBeTruthy())

    // Completing pairing switches to the standard connected screen.
    completePairingMock.mockResolvedValue({
      ok: true,
      value: { paired: true, ownerOpenId: 'ou_owner_maya' }
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })
    await waitFor(() => expect(screen.getByText('Try it in Lark')).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Scout is in Lark' })).toBeTruthy()
    expect(screen.queryByText('for Scout')).toBeNull()
  })

  it('keeps both labels in the step 1 primary button sizing grid across Feishu and Lark', () => {
    renderDialog(true)
    const feishuPrimary = screen.getByRole('button', { name: 'Show QR code' })
    const hiddenManual = feishuPrimary.querySelector('[aria-hidden="true"]')
    expect(hiddenManual?.textContent).toBe('Set up manually')
    expect(hiddenManual?.className).toContain('invisible')

    fireEvent.click(screen.getByRole('radio', { name: 'Lark' }))
    const larkPrimary = screen.getByRole('button', { name: 'Set up manually' })
    const hiddenQr = larkPrimary.querySelector('[aria-hidden="true"]')
    expect(hiddenQr?.textContent).toBe('Show QR code')
    expect(hiddenQr?.className).toContain('invisible')
  })

  it('uses the Telegram-style QR layout, dims expired/cancelled codes, disables links, and retries with Get a new code', async () => {
    startQrMock
      .mockResolvedValueOnce({
        ok: true,
        value: {
          sessionId: 'sess-qr-1',
          verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=ONE',
          intervalSec: 1,
          expiresAt: Date.now() + 600_000,
          expiresInSec: 600,
          region: 'feishu'
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          sessionId: 'sess-qr-2',
          verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=TWO',
          intervalSec: 1,
          expiresAt: Date.now() + 600_000,
          expiresInSec: 600,
          region: 'feishu'
        }
      })
    pollQrMock
      .mockResolvedValueOnce({ ok: true, value: { status: 'expired' } })
      .mockResolvedValueOnce({ ok: true, value: { status: 'denied' } })

    renderDialog(true)
    fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open in browser' }).hasAttribute('disabled')).toBe(
        false
      )
    )
    const actionGroup = screen.getByRole('group')
    const openBtn = screen.getByRole('button', { name: 'Open in browser' })
    const copyBtn = screen.getByRole('button', { name: 'Copy link' })
    expect(actionGroup.contains(openBtn)).toBe(true)
    expect(actionGroup.contains(copyBtn)).toBe(true)
    expect(copyBtn.textContent).toBe('')
    expect(openBtn.hasAttribute('disabled')).toBe(false)
    expect(copyBtn.hasAttribute('disabled')).toBe(false)
    expect(document.querySelector('[data-qr-state]')?.getAttribute('data-qr-state')).not.toBe(
      'inactive'
    )

    // Expired: dim QR, disable open + copy links, retry reads "Get a new code".
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100)
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Get a new code' })).toBeTruthy())
    expect(document.querySelector('[data-qr-state="inactive"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open in browser' }).hasAttribute('disabled')).toBe(
      true
    )
    expect(screen.getByRole('button', { name: 'Nothing to copy' }).hasAttribute('disabled')).toBe(
      true
    )

    // Retry starts a fresh code and re-enables open + copy.
    fireEvent.click(screen.getByRole('button', { name: 'Get a new code' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open in browser' }).hasAttribute('disabled')).toBe(
        false
      )
    )
    expect(screen.getByRole('button', { name: 'Copy link' }).hasAttribute('disabled')).toBe(false)

    // Cancelled (access_denied): dim QR, disable open + copy links, retry reads "Get a new code".
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100)
    })
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(document.querySelector('[data-qr-state="inactive"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Get a new code' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show QR code' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open in browser' }).hasAttribute('disabled')).toBe(
      true
    )
    expect(screen.getByRole('button', { name: 'Nothing to copy' }).hasAttribute('disabled')).toBe(
      true
    )
  })

  it('uses the Lark app name in Try it in Lark after manual pairing and shows Signed in as only when known', async () => {
    const manualBot: Bot = { ...BOT, name: "Maya's agent" }
    const larkApp = {
      ...APP,
      botName: 'LarkScout',
      ownerOpenId: undefined
    }
    connectManualMock.mockResolvedValue({
      ok: true,
      value: {
        status: 'pairing_needed',
        app: { ...larkApp, botName: undefined },
        pairingCode: '808648'
      }
    })
    completePairingMock.mockResolvedValue({
      ok: true,
      value: {
        paired: true,
        ownerOpenId: 'ou_owner_maya',
        app: { ...larkApp, ownerOpenId: 'ou_owner_maya' }
      }
    })
    stateMock.mockResolvedValue({
      ok: true,
      value: { apps: [{ ...larkApp, ownerOpenId: 'ou_owner_maya' }] }
    })

    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog bot={manualBot} open onOpenChange={vi.fn()} />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    await openManualAndConnect()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100)
    })

    await waitFor(() => expect(screen.getByText('Try it in Lark')).toBeTruthy())
    expect(screen.getByRole('heading', { name: "Maya's agent is in Lark" })).toBeTruthy()
    expect(screen.getByText('Direct message LarkScout')).toBeTruthy()
    expect(screen.getByText('or mention in any group LarkScout is in')).toBeTruthy()
    expect(screen.getByText('@LarkScout check staging logs')).toBeTruthy()
    expect(screen.queryByText("@Maya's agent check staging logs")).toBeNull()
    expect(screen.queryByText(/Signed in as/)).toBeNull()

    cleanup()

    // When owner/tenant name is known, the Signed in as ... Not you? line renders.
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog
            bot={manualBot}
            open
            onOpenChange={vi.fn()}
            initialStep={{
              kind: 'connected',
              region: 'lark',
              app: {
                ...larkApp,
                ownerOpenId: 'ou_owner_maya',
                ownerName: 'Maya Lin',
                tenantName: 'Northstar Labs'
              },
              error: null
            }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    expect(screen.getByText(/Signed in as Maya Lin in Northstar Labs/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Not you?' })).toBeTruthy()
    expect(screen.getByText('@LarkScout check staging logs')).toBeTruthy()
  })

  it('keeps enablement warning on pending-enable and transitions to quiet pending-admin and connected on checkApproval', async () => {
    const feishuApp = {
      ...APP,
      region: 'feishu' as const,
      tenantName: 'Northstar Labs',
      ownerName: 'Maya Lin',
      groupMsgStatus: 'pending_admin' as const,
      appEnabled: false
    }
    checkApprovalMock.mockResolvedValue({
      ok: true,
      value: { status: 'pending_enable', groupMsgStatus: 'pending_admin', appEnabled: false }
    })

    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog
            bot={BOT}
            open
            onOpenChange={vi.fn()}
            initialStep={{ kind: 'pending-enable', region: 'feishu', app: feishuApp, error: null }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    expect(screen.getByRole('heading', { name: 'Waiting for admin approval' })).toBeTruthy()
    expect(screen.getByText(/once the app is enabled/i)).toBeTruthy()
    expect(screen.queryByText(/work now/i)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('button', { name: 'Copy admin approval link' })).toBeTruthy()

    // Admin enables the app without approving group-read -> moves to quiet mention-only step.
    checkApprovalMock.mockResolvedValue({
      ok: true,
      value: { status: 'pending_admin', groupMsgStatus: 'pending_admin', appEnabled: true }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Scout is in Feishu' })).toBeTruthy()
    )
    expect(screen.getByText(/work now/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()

    // Admin approves group-read -> moves to connected Try-it step.
    checkApprovalMock.mockResolvedValue({
      ok: true,
      value: { status: 'connected', groupMsgStatus: 'active', appEnabled: true }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(screen.getByText('Try it in Feishu')).toBeTruthy())
  })

  it('discards a superseded automatic approval reply after a newer Check again already connected', async () => {
    let resolveStale!: (v: unknown) => void
    const staleReply = new Promise((resolve) => {
      resolveStale = resolve
    })
    checkApprovalMock.mockReturnValueOnce(staleReply).mockResolvedValueOnce({
      ok: true,
      value: { status: 'connected', groupMsgStatus: 'active', appEnabled: true }
    })

    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog
            bot={BOT}
            open
            onOpenChange={vi.fn()}
            initialStep={{
              kind: 'pending-enable',
              region: 'feishu',
              app: {
                ...APP,
                region: 'feishu',
                groupMsgStatus: 'pending_admin',
                appEnabled: false
              },
              error: null
            }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(screen.getByText('Try it in Feishu')).toBeTruthy())

    // Late reply from the superseded automatic check must not replace the connected screen.
    await act(async () => {
      resolveStale({
        ok: true,
        value: { status: 'pending_admin', groupMsgStatus: 'pending_admin', appEnabled: true }
      })
      await Promise.resolve()
    })
    expect(screen.getByText('Try it in Feishu')).toBeTruthy()
    expect(screen.queryByText(/work now/i)).toBeNull()
  })

  it('keeps the 10 s cadence when pending_admin repeats without appEnabled', async () => {
    checkApprovalMock.mockResolvedValue({
      ok: true,
      value: { status: 'pending_admin', groupMsgStatus: 'pending_admin' }
    })

    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog
            bot={BOT}
            open
            onOpenChange={vi.fn()}
            initialStep={{
              kind: 'pending-admin',
              region: 'feishu',
              app: { ...APP, region: 'feishu', groupMsgStatus: 'pending_admin' },
              error: null
            }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(checkApprovalMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_500)
    })
    expect(checkApprovalMock).toHaveBeenCalledTimes(2)
  })

  it('skips interval ticks while a slow approval check is in flight so its reply still lands', async () => {
    let resolveSlow!: (v: unknown) => void
    checkApprovalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlow = resolve
        })
    )

    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog
            bot={BOT}
            open
            onOpenChange={vi.fn()}
            initialStep={{
              kind: 'pending-enable',
              region: 'feishu',
              app: {
                ...APP,
                region: 'feishu',
                groupMsgStatus: 'pending_admin',
                appEnabled: false
              },
              error: null
            }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000)
    })
    expect(checkApprovalMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveSlow({
        ok: true,
        value: { status: 'connected', groupMsgStatus: 'active', appEnabled: true }
      })
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByText('Try it in Feishu')).toBeTruthy())
  })
})

describe('BotLarkSetupDialog duplicate App ID refusal', () => {
  const DUP_APP_ID = 'cli_a1b2c3d4e5f60001'
  const OTHER_APP_ID = 'cli_a1b2c3d4e5f60002'
  const PAIRED_HOST = toRuntimeExecutionHostId('env-mac-studio')
  const UNNAMED_HOST = toRuntimeExecutionHostId('env-unnamed')

  beforeEach(() => {
    connectManualMock.mockReset()
    stateMock.mockReset().mockResolvedValue({ ok: true, value: { apps: [] } })
    readBotsMock.mockReset().mockReturnValue([])
    selectBotComputerLabelMock.mockReset().mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
  })

  function renderManualDialog(bot: Bot = BOT, replaceApp?: { appId: string; region: 'feishu' }) {
    return render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkSetupDialog
            bot={bot}
            open
            onOpenChange={vi.fn()}
            replaceApp={replaceApp}
            initialStep={replaceApp ? undefined : { kind: 'manual', region: 'feishu', error: null }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
  }

  function submitManual(appId: string, secret = 'sec_test_1234') {
    const appIdInput = screen.getByLabelText('App ID')
    fireEvent.change(appIdInput, { target: { value: appId } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: secret } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  }

  it('refuses an App ID already connected on a named paired server and clears the error on edit', () => {
    readBotsMock.mockReturnValue([
      stampBotHost(PAIRED_HOST, {
        ...BOT,
        id: 'bot-remote',
        larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
      })
    ])
    selectBotComputerLabelMock.mockImplementation((_state, hostId) =>
      hostId === PAIRED_HOST ? 'Mac Studio' : null
    )

    renderManualDialog()
    submitManual(DUP_APP_ID)

    expect(connectManualMock).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(
      'This Feishu app is already connected on Mac Studio. Disconnect it there, or use a separate app.'
    )
    const appIdInput = screen.getByLabelText('App ID')
    expect(appIdInput.getAttribute('aria-invalid')).toBe('true')
    expect(appIdInput.getAttribute('aria-describedby')).toBe(alert.id)

    fireEvent.change(appIdInput, { target: { value: OTHER_APP_ID } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(appIdInput.getAttribute('aria-invalid')).toBeNull()
    expect(appIdInput.getAttribute('aria-describedby')).toBeNull()
  })

  it('refuses with the local message when this computer holds the App ID or same-host RPC returns app_already_linked', async () => {
    readBotsMock.mockReturnValue([
      {
        ...BOT,
        id: 'bot-local',
        hostId: LOCAL_EXECUTION_HOST_ID,
        larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
      }
    ])

    renderManualDialog(stampBotHost(PAIRED_HOST, { ...BOT, id: 'bot-remote' }))
    submitManual(DUP_APP_ID)

    expect(connectManualMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(
      'This Feishu app is already connected on this computer. Disconnect it first, or use a separate app.'
    )
    expect(screen.getByLabelText('App ID').getAttribute('aria-invalid')).toBe('true')

    cleanup()

    // Same-host backend fallback when the catalog has not listed the other local bot yet.
    readBotsMock.mockReturnValue([])
    connectManualMock.mockResolvedValue({ ok: false, error: 'app_already_linked' })
    renderManualDialog(BOT)
    submitManual(DUP_APP_ID)

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'This Feishu app is already connected on this computer. Disconnect it first, or use a separate app.'
      )
    )
    expect(screen.getByLabelText('App ID').getAttribute('aria-invalid')).toBe('true')
  })

  it('falls back to the generic other-computer message when the paired server has no name', () => {
    readBotsMock.mockReturnValue([
      stampBotHost(UNNAMED_HOST, {
        ...BOT,
        id: 'bot-unnamed',
        larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
      })
    ])
    // Raw environmentId fallback from getExecutionHostLabel must not be shown as a computer name.
    selectBotComputerLabelMock.mockReturnValue('env-unnamed')

    renderManualDialog()
    submitManual(DUP_APP_ID)

    expect(connectManualMock).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(
      'This Feishu app is already connected on another computer. Disconnect it there, or use a separate app.'
    )
    expect(screen.getByLabelText('App ID').getAttribute('aria-invalid')).toBe('true')
  })

  it('allows the same bot re-connecting its own App ID on the same computer (manual and replaceApp)', async () => {
    const botWithApp: Bot = {
      ...BOT,
      larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
    }
    readBotsMock.mockReturnValue([botWithApp])
    connectManualMock.mockResolvedValue({
      ok: true,
      value: { status: 'connected', app: { ...APP, appId: DUP_APP_ID, region: 'feishu' } }
    })

    renderManualDialog(botWithApp)
    submitManual(DUP_APP_ID)

    await screen.findByText('Finish in Feishu')
    expect(connectManualMock).toHaveBeenCalledTimes(1)

    cleanup()
    connectManualMock.mockClear()

    renderManualDialog(botWithApp, { appId: DUP_APP_ID, region: 'feishu' })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_new_5678' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save & reconnect' }))

    await screen.findByText('Try it in Feishu')
    expect(connectManualMock).toHaveBeenCalledTimes(1)
  })

  it('allows rotating an App Secret via replaceApp even when another computer also holds the App ID', async () => {
    const botWithApp: Bot = {
      ...BOT,
      larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
    }
    readBotsMock.mockReturnValue([
      botWithApp,
      stampBotHost(PAIRED_HOST, {
        ...BOT,
        id: 'bot-remote',
        larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
      })
    ])
    selectBotComputerLabelMock.mockImplementation((_state, hostId) =>
      hostId === PAIRED_HOST ? 'Mac Studio' : null
    )
    connectManualMock.mockResolvedValue({
      ok: true,
      value: { status: 'connected', app: { ...APP, appId: DUP_APP_ID, region: 'feishu' } }
    })

    renderManualDialog(botWithApp, { appId: DUP_APP_ID, region: 'feishu' })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_rotated_99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save & reconnect' }))

    await screen.findByText('Try it in Feishu')
    expect(connectManualMock).toHaveBeenCalledWith({
      botId: BOT.id,
      region: 'feishu',
      appId: DUP_APP_ID,
      appSecret: 'sec_rotated_99',
      replaceAppId: DUP_APP_ID
    })
  })

  it('allows connecting a different App ID when another computer holds another app', async () => {
    readBotsMock.mockReturnValue([
      stampBotHost(PAIRED_HOST, {
        ...BOT,
        id: 'bot-remote',
        larkApps: [{ appId: DUP_APP_ID, region: 'feishu' }]
      })
    ])
    selectBotComputerLabelMock.mockImplementation((_state, hostId) =>
      hostId === PAIRED_HOST ? 'Mac Studio' : null
    )
    connectManualMock.mockResolvedValue({
      ok: true,
      value: { status: 'connected', app: { ...APP, appId: OTHER_APP_ID, region: 'feishu' } }
    })

    renderManualDialog()
    submitManual(OTHER_APP_ID)

    await screen.findByText('Finish in Feishu')
    expect(connectManualMock).toHaveBeenCalledWith(
      expect.objectContaining({ botId: BOT.id, appId: OTHER_APP_ID })
    )
  })

  it('shows specific Feishu failure reasons in manual setup and drops "or set up manually"', async () => {
    const cases: {
      res:
        | { ok: false; error: string; detail?: string }
        | { ok: true; value: { status: 'auth_error'; error: string } }
      expected: string
    }[] = [
      {
        res: { ok: false, error: 'platform_policy' },
        expected: 'Feishu blocked this app (platform policy).'
      },
      {
        res: { ok: false, error: 'bot_feature_disabled' },
        expected: 'Turn on the bot feature for this app in the Feishu developer console.'
      },
      {
        res: { ok: false, error: 'network_error' },
        expected: "Couldn't reach Feishu (network or proxy)."
      },
      {
        res: {
          ok: false,
          error: 'api_refused',
          detail: 'Access denied due to platform policy (21001)'
        },
        expected: 'Feishu refused the connection: Access denied due to platform policy (21001)'
      },
      {
        res: { ok: false, error: 'connect_failed' },
        expected: 'Could not connect to Feishu. Try again.'
      },
      {
        res: { ok: true, value: { status: 'auth_error', error: 'invalid_credentials' } },
        expected:
          'Those credentials were not accepted by Feishu. Check the App ID, App Secret, and region.'
      }
    ]

    for (const { res, expected } of cases) {
      connectManualMock.mockResolvedValueOnce(res)
      renderManualDialog()
      submitManual(OTHER_APP_ID)
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(expected))
      expect(screen.getByRole('alert').textContent).not.toContain('set up manually')
      cleanup()
    }
  })
})
