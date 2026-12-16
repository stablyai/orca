// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotLarkSetupDialog } from './BotLarkSetupDialog'

const connectManualMock = vi.fn()
const stateMock = vi.fn()
const startQrMock = vi.fn()
const pollQrMock = vi.fn()
const cancelQrMock = vi.fn()

vi.mock('@/lib/bot-lark-calls', () => ({
  botLarkCalls: () => ({
    connectManual: connectManualMock,
    state: stateMock,
    completePairing: vi.fn().mockResolvedValue({ ok: true, value: { paired: false } }),
    startQr: startQrMock,
    pollQr: pollQrMock,
    checkApproval: vi.fn(),
    cancelQr: cancelQrMock
  })
}))

vi.mock('@/lib/bot-lark-state', () => ({
  refreshBotLark: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/bot-catalog', () => ({
  readBots: () => [],
  refreshBotHost: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/connector-setup-open', () => ({
  useConnectorSetupOpen: () => undefined
}))

vi.mock('../use-bot-host-label', () => ({
  useBotHostLabel: () => null,
  useBotComputerLabel: () => "Maya's MacBook",
  selectBotComputerLabel: () => null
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
  region: 'feishu' as const,
  botId: 'bot-scout',
  botName: 'Scout',
  ownerOpenId: 'ou_owner_maya',
  wsState: 'connected' as const
}

function renderAtManual(region: 'feishu' | 'lark') {
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotLarkSetupDialog
          bot={BOT}
          open
          onOpenChange={vi.fn()}
          initialStep={{ kind: 'manual', region, error: null }}
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

describe('BotLarkSetupDialog manual-to-QR switching', () => {
  beforeEach(() => {
    connectManualMock.mockReset()
    startQrMock.mockReset()
    pollQrMock.mockReset()
    cancelQrMock.mockReset().mockResolvedValue({ ok: true, value: undefined })
    stateMock.mockReset().mockResolvedValue({ ok: true, value: { apps: [] } })
  })

  afterEach(() => {
    cleanup()
  })

  it('starts QR directly for Feishu from manual setup with a loading QR frame and handles failure on the QR step', async () => {
    let resolveQr!: (v: unknown) => void
    startQrMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveQr = resolve
      })
    )

    renderAtManual('feishu')
    fireEvent.click(screen.getByRole('button', { name: 'Use QR code instead' }))

    expect(startQrMock).toHaveBeenCalledWith({ botId: BOT.id, region: 'feishu' })
    expect(screen.queryByText('Choose Feishu or Lark')).toBeNull()
    expect(document.querySelector('[data-qr-state="loading"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open in browser' }).hasAttribute('disabled')).toBe(
      true
    )

    await act(async () => {
      resolveQr({
        ok: true,
        value: {
          sessionId: 'sess-direct-1',
          verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=DIR1',
          intervalSec: 5,
          expiresAt: Date.now() + 600_000,
          expiresInSec: 600,
          region: 'feishu'
        }
      })
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open in browser' }).hasAttribute('disabled')).toBe(
        false
      )
    )
    expect(screen.getByRole('button', { name: 'Copy link' }).hasAttribute('disabled')).toBe(false)

    // Failing startQr from manual stays on the QR step with retry + Set up manually.
    fireEvent.click(screen.getByRole('button', { name: 'Set up manually' }))
    startQrMock.mockResolvedValueOnce({ ok: false, error: 'network_error' })
    fireEvent.click(screen.getByRole('button', { name: 'Use QR code instead' }))

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(document.querySelector('[data-qr-state="inactive"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Get a new code' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Set up manually' })).toBeTruthy()
  })

  it('keeps returning to region selection for the non-QR Lark region', () => {
    renderAtManual('lark')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(startQrMock).not.toHaveBeenCalled()
    expect(screen.getByText('Choose Feishu or Lark')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Lark' }).getAttribute('aria-checked')).toBe('true')
  })

  it('drops a stale startQr reply after cancelling QR and picking another region', async () => {
    let resolveStaleQr!: (v: unknown) => void
    startQrMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStaleQr = resolve
      })
    )

    renderAtManual('feishu')
    fireEvent.click(screen.getByRole('button', { name: 'Use QR code instead' }))
    expect(document.querySelector('[data-qr-state="loading"]')).toBeTruthy()

    // Cancel QR back to manual and switch to Lark before the Feishu startQr resolves.
    fireEvent.click(screen.getByRole('button', { name: 'Set up manually' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Lark' }))
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()

    await act(async () => {
      resolveStaleQr({
        ok: true,
        value: {
          sessionId: 'sess-stale-feishu',
          verificationUriComplete: 'https://accounts.feishu.cn/oauth/v1/app/registration?code=OLD',
          intervalSec: 5,
          expiresAt: Date.now() + 600_000,
          expiresInSec: 600,
          region: 'feishu'
        }
      })
      await Promise.resolve()
    })

    // Must remain on Lark manual setup and cancel the orphaned Feishu QR session.
    expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(cancelQrMock).toHaveBeenCalledWith({ sessionId: 'sess-stale-feishu' })
  })

  it('disables Use QR code instead while manual connect is in flight without disabling Close', async () => {
    let resolveConnect!: (v: unknown) => void
    connectManualMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveConnect = resolve
      })
    )

    renderAtManual('feishu')
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: APP.appId } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'sec_test_1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    expect(
      screen.getByRole('button', { name: 'Use QR code instead' }).hasAttribute('disabled')
    ).toBe(true)
    expect(screen.getByRole('button', { name: 'Connect' }).hasAttribute('disabled')).toBe(true)
    const closeButtons = screen.getAllByRole('button', { name: 'Close' })
    expect(closeButtons.every((button) => !button.hasAttribute('disabled'))).toBe(true)

    await act(async () => {
      resolveConnect({ ok: true, value: { status: 'connected', app: APP } })
      await Promise.resolve()
    })
    await screen.findByText('Finish in Feishu')
  })
})
