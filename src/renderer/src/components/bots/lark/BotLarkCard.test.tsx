// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot, BotLarkApp, BotTelegramLink } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotTelegramCard } from '../telegram/BotTelegramCard'
import { BotLarkCard } from './BotLarkCard'

const exportLarkDiagnosticsMock = vi.fn()
const exportTelegramDiagnosticsMock = vi.fn()

vi.mock('@/lib/bot-lark-calls', () => ({
  botLarkCalls: () => ({
    state: vi.fn().mockResolvedValue({ ok: true, value: { apps: [] } }),
    checkApproval: vi.fn(),
    exportDiagnostics: exportLarkDiagnosticsMock,
    disconnect: vi.fn(),
    people: vi.fn()
  })
}))

vi.mock('@/lib/bot-connector-host-calls', () => ({
  botTelegramCalls: () => ({
    state: vi.fn().mockResolvedValue({ ok: true, value: { bots: [] } }),
    checkPrivacy: vi.fn(),
    retry: vi.fn(),
    claimState: vi.fn(),
    exportDiagnostics: exportTelegramDiagnosticsMock,
    disconnect: vi.fn(),
    people: vi.fn()
  })
}))

vi.mock('@/lib/bot-lark-state', () => ({
  refreshBotLark: vi.fn().mockResolvedValue(undefined),
  useBotLark: () => ({
    status: 'ready',
    lark: {
      apps: [
        {
          appId: 'cli_a1b2c3d4e5f60001',
          region: 'lark',
          botId: 'bot-scout',
          botName: 'Scout',
          ownerOpenId: 'ou_owner_ada',
          groupMsgStatus: 'pending_admin',
          wsState: 'connected'
        }
      ]
    }
  })
}))

vi.mock('@/lib/bot-telegram-state', () => ({
  refreshBotTelegram: vi.fn().mockResolvedValue(undefined),
  useBotTelegram: () => ({
    status: 'ready',
    telegram: {
      bots: [
        {
          telegramBotId: 'tg-1',
          botId: 'bot-scout',
          botUsername: 'scout_bot',
          botName: 'Scout',
          ownerTelegramUserId: '7001',
          ownerName: 'Ada',
          pollState: 'connected',
          canReadAllGroupMessages: true
        }
      ]
    }
  })
}))

vi.mock('@/lib/bot-catalog', () => ({
  refreshBotHost: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../use-bot-host-label', () => ({
  useBotComputerLabel: () => "Ada's MacBook"
}))

vi.mock('../use-bot-who-can-ask', () => ({
  useWhoCanAskRequests: () => []
}))

vi.mock('../BotWhoCanAskInsetList', () => ({
  BotWhoCanAskInsetList: () => null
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
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000
}

const LARK_APP: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'lark',
  botName: 'Scout',
  ownerOpenId: 'ou_owner_ada'
}

const TELEGRAM_LINK: BotTelegramLink = {
  telegramBotId: 'tg-1',
  botUsername: 'scout_bot',
  botName: 'Scout',
  ownerTelegramUserId: '7001',
  ownerName: 'Ada'
}

function openActionsMenu(label: string) {
  const trigger = screen.getByRole('button', { name: label })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  fireEvent.click(trigger)
}

describe('BotLarkCard and BotTelegramCard diagnostics copy and Lark fallback copy', () => {
  const writeClipboardText = vi.fn()
  const navWriteText = vi.fn()

  beforeEach(() => {
    exportLarkDiagnosticsMock.mockReset()
    exportTelegramDiagnosticsMock.mockReset()
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    navWriteText.mockReset().mockRejectedValue(new DOMException('Document is not focused'))
    vi.spyOn(toast, 'success').mockImplementation(() => '')
    vi.spyOn(toast, 'error').mockImplementation(() => '')
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ui: { writeClipboardText } }
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: navWriteText }
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('uses window.api.ui.writeClipboardText for Lark and Telegram diagnostics, surfaces write failures, and avoids repeating botName when tenantName is absent', async () => {
    exportLarkDiagnosticsMock.mockResolvedValue({ ok: true, value: { json: '{"app":"lark"}' } })
    exportTelegramDiagnosticsMock.mockResolvedValue({
      ok: true,
      value: { json: '{"app":"telegram"}' }
    })

    const view = render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotLarkCard bot={BOT} app={LARK_APP} defaultOpen />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    // Without tenantName, pending-admin copy says "in Lark", not "in Scout".
    expect(screen.getByText(/An org admin in Lark must approve/)).toBeTruthy()
    expect(screen.queryByText(/An org admin in Scout must approve/)).toBeNull()

    openActionsMenu('Lark actions')
    fireEvent.click(await screen.findByText('Export diagnostics'))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith('{"app":"lark"}'))
    expect(navWriteText).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Diagnostics copied to clipboard')

    // Write failure surfaces an error toast rather than failing silently.
    writeClipboardText.mockRejectedValueOnce(new Error('clipboard unavailable'))
    openActionsMenu('Lark actions')
    fireEvent.click(await screen.findByText('Export diagnostics'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Could not copy diagnostics to clipboard',
        expect.anything()
      )
    )

    // Telegram shares the same clipboard path and surfaces failures.
    view.rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <BotTelegramCard bot={BOT} link={TELEGRAM_LINK} defaultOpen />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    openActionsMenu('Telegram actions')
    fireEvent.click(await screen.findByText('Export diagnostics'))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith('{"app":"telegram"}'))
    expect(navWriteText).not.toHaveBeenCalled()
  })
})
