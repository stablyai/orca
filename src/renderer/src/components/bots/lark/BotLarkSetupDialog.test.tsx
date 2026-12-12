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
const completePairingMock = vi.fn()

vi.mock('@/lib/bot-lark-calls', () => ({
  botLarkCalls: () => ({
    connectManual: connectManualMock,
    state: stateMock,
    completePairing: completePairingMock,
    cancelQr: vi.fn().mockResolvedValue({ ok: true, value: undefined })
  })
}))

vi.mock('@/lib/bot-lark-state', () => ({
  refreshBotLark: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/bot-catalog', () => ({
  refreshBotHost: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/lib/connector-setup-open', () => ({
  useConnectorSetupOpen: () => undefined
}))

vi.mock('../use-bot-host-label', () => ({
  useBotHostLabel: () => null,
  useBotComputerLabel: () => "Maya's MacBook"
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
})
