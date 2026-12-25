// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeBot } from '../../automations/automations-page-fixtures'
import type { Bot } from '../../../../../shared/bot-types'
import { structuredAgentSessionStatusBlock } from '../../../../../shared/agent-session/view/structured-agent-session-status-block'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { NativeChatHarnessSwitchControl } from '../../native-chat/session/options/structured/use-native-chat-harness-switch'
import { NativeChatNoticeRow } from '../../native-chat/messages/notices/NativeChatNoticeRow'
import { BotChatSwitchScopeContext, useBotChatHarnessSwitch } from './bot-chat-switch'

const switchTo = vi.hoisted(() => vi.fn(async () => true))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }))
const bots = vi.hoisted((): { page: Bot | null } => ({ page: null }))
vi.mock('sonner', () => ({ toast }))
vi.mock('../workspaces/bot-workspace', () => ({ useBotForWorkspace: () => bots.page }))
vi.mock('../../native-chat/session/options/structured/use-native-chat-harness-switch', () => ({
  useNativeChatHarnessSwitch: (): NativeChatHarnessSwitchControl => ({
    activeAgent: 'antigravity',
    pendingSwitch: null,
    selectedAgent: 'antigravity',
    switching: false,
    switchTo
  })
}))

const HOME = 'home-session'
const bot = makeBot({
  id: 'bot-builder',
  name: 'Bot Builder',
  folderWorkspaceId: 'fw-bot-builder',
  agent: 'antigravity',
  chatSessionId: HOME
})

function useSwitch(sessionId: string) {
  return useBotChatHarnessSwitch('folder:fw-bot-builder', {
    sessionId,
    target: { kind: 'local' },
    activeAgent: 'antigravity',
    transportEnabled: true
  })
}

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <ConfirmationDialogProvider>{children}</ConfirmationDialogProvider>
)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  bots.page = bot
  const settings = { ...useAppStore.getState().settings!, skipBotAgentSwitchConfirm: false }
  useAppStore.setState({
    settings,
    updateSettingsOrThrow: async (updates) => {
      useAppStore.setState((state) => ({ settings: { ...state.settings!, ...updates } }))
    }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("switching the agent in a bot's Home Chat", () => {
  it('asks first: Cancel and Esc keep the agent, Don’t ask again skips the next ask', async () => {
    const { result } = renderHook(() => useSwitch(HOME), { wrapper })
    const user = userEvent.setup()
    const pick = (): Promise<boolean> => result.current.harnessSwitch!.switchTo('claude')

    let cancelled!: Promise<boolean>
    act(() => {
      cancelled = pick()
    })
    expect(await screen.findByText(/Switch Bot Builder to /)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await expect(cancelled).resolves.toBe(false)

    let escaped!: Promise<boolean>
    act(() => {
      escaped = pick()
    })
    await screen.findByText(/Switch Bot Builder to /)
    await user.keyboard('{Escape}')
    await expect(escaped).resolves.toBe(false)
    expect(switchTo).not.toHaveBeenCalled()

    let confirmed!: Promise<boolean>
    act(() => {
      confirmed = pick()
    })
    await screen.findByText(/Switch Bot Builder to /)
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /^Switch to / }))
    await expect(confirmed).resolves.toBe(true)
    expect(switchTo).toHaveBeenCalledWith('claude', undefined, undefined)
    await waitFor(() =>
      expect(useAppStore.getState().settings?.skipBotAgentSwitchConfirm).toBe(true)
    )

    await act(async () => {
      await expect(pick()).resolves.toBe(true)
    })
    expect(screen.queryByText(/Switch Bot Builder to /)).toBeNull()
    expect(switchTo).toHaveBeenCalledTimes(2)
  })

  it('never asks for a model or effort change, and a teammate’s chats neither ask nor note', async () => {
    const own = renderHook(() => useSwitch(HOME), { wrapper })
    await act(() => own.result.current.harnessSwitch!.switchTo('antigravity', { effort: 'high' }))
    const shareViewer = { accountId: 'teammate', ownerName: 'Owner', teammates: [] }
    bots.page = { ...bot, shareViewer }
    const teammate = renderHook(() => useSwitch('side-session'), { wrapper })
    await act(() => teammate.result.current.harnessSwitch!.switchTo('claude'))
    expect(screen.queryByText(/Switch Bot Builder to /)).toBeNull()
    expect(switchTo).toHaveBeenCalledTimes(2)
    expect(teammate.result.current.switchScope).toBeNull()
    expect(toast).not.toHaveBeenCalled()
  })
})

describe("switching the agent in a bot's side chat or Slack thread", () => {
  it('switches at once without a toast and marks the divider This chat only with a tooltip', async () => {
    const { result } = renderHook(() => useSwitch('side-session'), { wrapper })
    await act(() => result.current.harnessSwitch!.switchTo('claude'))
    expect(screen.queryByText(/Switch Bot Builder to /)).toBeNull()
    expect(switchTo).toHaveBeenCalledWith('claude')
    expect(toast).not.toHaveBeenCalled()

    const block = structuredAgentSessionStatusBlock({
      kind: 'status',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
      text: 'Switched',
      harnessSwitch: { fromAgent: 'antigravity', toAgent: 'claude' }
    })
    const user = userEvent.setup()
    render(
      <TooltipProvider delayDuration={0}>
        <BotChatSwitchScopeContext.Provider value={result.current.switchScope}>
          <NativeChatNoticeRow block={block} />
        </BotChatSwitchScopeContext.Provider>
      </TooltipProvider>
    )
    expect(screen.getByRole('separator').textContent).toContain('This chat only')
    await user.tab()
    expect(
      await screen.findByRole('tooltip', {
        name: /Bot Builder’s default stays .+\. Switch in Home Chat to change it\./
      })
    ).toBeTruthy()
  })
})
