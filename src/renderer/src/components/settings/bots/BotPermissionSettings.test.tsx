// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { resolveNewChatPermissionForSettings } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '../../../../../shared/bot-types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { SettingsControlsOffContext } from '@/components/bots/settings-view/BotSettingsRows'
import { BotPermissionSettings, useBotPermissionRowValue } from './BotGeneralSettings'

const { hostOffline, hostLabel, readHostSettings } = vi.hoisted(() => {
  const label: { current: string | null } = { current: null }
  return {
    hostOffline: { current: false },
    hostLabel: label,
    readHostSettings:
      vi.fn<
        (owner: unknown, signal: AbortSignal) => Promise<{ agentPermission?: unknown } | null>
      >()
  }
})

vi.mock('@/lib/bot-host-views', () => ({
  useBotHostOffline: () => hostOffline.current
}))
vi.mock('@/components/bots/use-bot-host-label', () => ({
  useBotHostLabel: () => hostLabel.current,
  useBotComputerLabel: () => hostLabel.current
}))
vi.mock('@/components/bots/settings-view/BotComputerPage', () => ({
  useBotComputerName: () => hostLabel.current ?? 'This computer'
}))
vi.mock('@/runtime/agent-launch-settings/agent-launch-settings-transport', () => ({
  readHostAgentLaunchSettings: (owner: unknown, signal: AbortSignal) =>
    readHostSettings(owner, signal),
  subscribeHostAgentLaunchSettings: () => () => {}
}))
vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: () => () => {}
}))

function makeBot(overrides: Partial<Omit<Bot, 'hostId'>> & { hostId?: ExecutionHostId } = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotPermissionSettings and useBotPermissionRowValue only read these fields.
  return {
    id: 'bot-1',
    name: 'Scout',
    agent: 'claude',
    hostId: 'local',
    permissionMode: undefined,
    ...overrides
  } as Bot
}

function RowValueProbe({ bot, computer }: { bot: Bot; computer: string }): React.JSX.Element {
  return <div data-testid="row-value">{useBotPermissionRowValue(bot, computer)}</div>
}

function renderWithTooltip(ui: React.ReactNode) {
  return render(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>)
}

const openSettingsTarget = vi.fn()
const openSettingsPage = vi.fn()
const PAIRED_HOST_ID = toRuntimeExecutionHostId('env1')

function setLocalPermission(
  agentPermissionDefault: 'own' | 'ask' | 'accept-edits' | 'auto' | 'full-access'
): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only agentPermissionDefault, agentPermissionOverrides and nativeChatPermissionMode.
    settings: { agentPermissionDefault, agentPermissionOverrides: {} } as never
  })
}

beforeEach(() => {
  hostOffline.current = false
  hostLabel.current = null
  readHostSettings.mockReset()
  openSettingsTarget.mockReset()
  openSettingsPage.mockReset()
  setLocalPermission('auto')
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hook reads id and createdAt only.
    runtimeEnvironments: [{ id: 'env1', createdAt: 1 }] as never,
    openSettingsTarget,
    openSettingsPage
  })
})

afterEach(() => {
  cleanup()
})

describe('resolveNewChatPermissionForSettings', () => {
  it('resolves typed defaults, per-agent overrides, own, legacy settings, fallbacks, and no-approval agents', () => {
    expect(
      resolveNewChatPermissionForSettings('claude', {
        agentPermissionDefault: 'auto',
        agentPermissionOverrides: {}
      })
    ).toEqual({ choice: 'auto', fellBackFrom: null })

    expect(
      resolveNewChatPermissionForSettings('claude', {
        agentPermissionDefault: 'ask',
        agentPermissionOverrides: { claude: 'own' }
      })
    ).toEqual({ choice: 'own', fellBackFrom: null })

    // Codex lacks accept-edits -> falls back to ask with fellBackFrom recorded.
    expect(
      resolveNewChatPermissionForSettings('codex', {
        agentPermissionDefault: 'accept-edits',
        agentPermissionOverrides: {}
      })
    ).toEqual({ choice: 'ask', fellBackFrom: 'accept-edits' })

    // ACP agents (gemini) lack auto -> falls back to ask with fellBackFrom recorded.
    expect(
      resolveNewChatPermissionForSettings('gemini', {
        agentPermissionDefault: 'auto',
        agentPermissionOverrides: {}
      })
    ).toEqual({ choice: 'ask', fellBackFrom: 'auto' })

    // Legacy nativeChatPermissionMode when agentPermissionDefault is absent.
    expect(
      resolveNewChatPermissionForSettings('codex', {
        nativeChatPermissionMode: 'accept-edits'
      })
    ).toEqual({ choice: 'ask', fellBackFrom: 'accept-edits' })

    // Agents that ask no approvals return null.
    expect(
      resolveNewChatPermissionForSettings('pi', {
        agentPermissionDefault: 'ask',
        agentPermissionOverrides: {}
      })
    ).toBeNull()
  })
})

describe('BotPermissionSettings', () => {
  it('follows the local default with a clickable Default badge, tooltip text, and Default row marker', () => {
    const bot = makeBot({ agent: 'claude', hostId: 'local' })
    const update = vi.fn(async () => bot)
    renderWithTooltip(
      <>
        <RowValueProbe bot={bot} computer="This computer" />
        <BotPermissionSettings bot={bot} update={update} />
      </>
    )

    expect(screen.queryByText('Same as chats')).toBeNull()
    expect(screen.queryByText('Default permission')).toBeNull()
    expect(screen.getByTestId('row-value').textContent).toBe('Default Approve for me')

    const autoRow = screen.getByRole('radio', { name: /Approve for me/ })
    expect(autoRow.getAttribute('aria-checked')).toBe('true')
    expect(autoRow.getAttribute('tabindex')).toBe('0')

    // Default badge sits outside role="radio", carries the tooltip text, and opens Settings → Agents.
    const badge = screen.getByRole('button', { name: 'Default' })
    expect(badge.closest('[role="radio"]')).toBeNull()
    expect(badge.getAttribute('aria-description')).toBe('From Settings → Agents')
    // No separate source line rendered inline under the mode.
    expect(screen.queryByText('From Settings → Agents')).toBeNull()

    fireEvent.click(badge)
    expect(update).not.toHaveBeenCalled()
    expect(openSettingsTarget).toHaveBeenCalledWith({
      pane: 'agents',
      repoId: null,
      hostScope: { kind: 'local' }
    })
    expect(openSettingsPage).toHaveBeenCalledTimes(1)

    // Arrow key moves selection to next mode in the radiogroup.
    fireEvent.keyDown(autoRow, { key: 'ArrowDown' })
    expect(update).toHaveBeenCalledWith({ permissionMode: 'full-access' })
  })

  it('pins any picked mode (including the tagged default) and resets back to following', () => {
    const followingBot = makeBot({ agent: 'claude', hostId: 'local' })
    const update = vi.fn(async () => followingBot)
    const { rerender } = renderWithTooltip(
      <BotPermissionSettings bot={followingBot} update={update} />
    )

    fireEvent.click(screen.getByRole('radio', { name: /Approve for me/ }))
    expect(update).toHaveBeenCalledWith({ permissionMode: 'auto' })

    const pinnedBot = makeBot({ agent: 'claude', hostId: 'local', permissionMode: 'full-access' })
    rerender(
      <TooltipProvider delayDuration={0}>
        <RowValueProbe bot={pinnedBot} computer="This computer" />
        <BotPermissionSettings bot={pinnedBot} update={update} />
      </TooltipProvider>
    )
    expect(screen.getByTestId('row-value').textContent).toBe('Full access')
    expect(screen.getByRole('radio', { name: /Full access/ }).getAttribute('aria-checked')).toBe(
      'true'
    )
    expect(screen.getByRole('radio', { name: /Approve for me/ }).getAttribute('aria-checked')).toBe(
      'false'
    )
    expect(screen.getByRole('button', { name: 'Default' })).toBeTruthy()

    const reset = screen.getByRole('button', { name: 'Reset to default' })
    expect(reset.closest('[role="radiogroup"]')).toBeNull()
    fireEvent.click(reset)
    expect(update).toHaveBeenLastCalledWith({ permissionMode: null })
  })

  it('reads paired host settings (never desktop) and puts fallback details in the Default badge tooltip', async () => {
    setLocalPermission('full-access')
    hostLabel.current = 'studio-mini'
    readHostSettings.mockResolvedValue({
      agentPermission: { default: 'accept-edits', overrides: {} }
    })

    const bot = makeBot({ agent: 'codex', hostId: PAIRED_HOST_ID })
    const update = vi.fn(async () => bot)
    renderWithTooltip(
      <>
        <RowValueProbe bot={bot} computer="studio-mini" />
        <BotPermissionSettings bot={bot} update={update} />
      </>
    )

    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByTestId('row-value').textContent).toBe('Default Ask for approval')
    const askRow = screen.getByRole('radio', { name: /Ask for approval/ })
    expect(askRow.getAttribute('aria-checked')).toBe('true')

    const badge = screen.getByRole('button', { name: 'Default' })
    const expectedTooltip =
      'From Settings → Agents on studio-mini. Codex has no Accept edits, so it starts in Ask for approval.'
    expect(badge.getAttribute('aria-description')).toBe(expectedTooltip)
    // Fallback text is in the tooltip, not a separate inline line.
    expect(screen.queryByText(expectedTooltip)).toBeNull()

    // Keyboard focus (Tab) opens the tooltip with the fallback text.
    fireEvent.keyDown(document, { key: 'Tab' })
    fireEvent.focus(badge)
    expect(await screen.findByRole('tooltip')).toBeTruthy()
    expect(screen.getByRole('tooltip').textContent).toBe(expectedTooltip)

    fireEvent.click(badge)
    expect(openSettingsTarget).toHaveBeenCalledWith({
      pane: 'agents',
      repoId: null,
      hostScope: { kind: 'environment', environmentId: 'env1' }
    })
  })

  it('shows a tagged Own settings row when host uses Own settings and clicking it resets', () => {
    setLocalPermission('own')
    const followingBot = makeBot({ agent: 'claude', hostId: 'local' })
    const update = vi.fn(async () => followingBot)
    const { rerender } = renderWithTooltip(
      <>
        <RowValueProbe bot={followingBot} computer="This computer" />
        <BotPermissionSettings bot={followingBot} update={update} />
      </>
    )

    expect(screen.getByTestId('row-value').textContent).toBe('Default Own settings')
    const ownRow = screen.getByRole('radio', { name: /Own settings/ })
    expect(ownRow.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: 'Default' })).toBeTruthy()

    // While pinned, Own settings remains unchecked as the reset target (never pins 'own').
    const pinnedBot = makeBot({ agent: 'claude', hostId: 'local', permissionMode: 'ask' })
    rerender(
      <TooltipProvider delayDuration={0}>
        <BotPermissionSettings bot={pinnedBot} update={update} />
      </TooltipProvider>
    )
    const ownRowPinned = screen.getByRole('radio', { name: /Own settings/ })
    expect(ownRowPinned.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(ownRowPinned)
    expect(update).toHaveBeenCalledWith({ permissionMode: null })
  })

  it('shows nothing tagged or checked when a paired host is offline, and "<host> offline" in the row', () => {
    hostOffline.current = true
    hostLabel.current = 'studio-mini'
    const followingBot = makeBot({ agent: 'claude', hostId: PAIRED_HOST_ID })
    const update = vi.fn(async () => followingBot)
    const { rerender } = renderWithTooltip(
      <SettingsControlsOffContext.Provider value={true}>
        <fieldset disabled>
          <RowValueProbe bot={followingBot} computer="studio-mini" />
          <BotPermissionSettings bot={followingBot} update={update} />
        </fieldset>
      </SettingsControlsOffContext.Provider>
    )

    expect(screen.getByTestId('row-value').textContent).toBe('studio-mini offline')
    expect(screen.getByText(/can’t read studio-mini right now/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Default' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Settings → Agents' })).toBeNull()
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.getAttribute('aria-checked')).toBe('false')
    }

    const pinnedBot = makeBot({
      agent: 'claude',
      hostId: PAIRED_HOST_ID,
      permissionMode: 'full-access'
    })
    rerender(
      <TooltipProvider delayDuration={0}>
        <SettingsControlsOffContext.Provider value={true}>
          <fieldset disabled>
            <RowValueProbe bot={pinnedBot} computer="studio-mini" />
            <BotPermissionSettings bot={pinnedBot} update={update} />
          </fieldset>
        </SettingsControlsOffContext.Provider>
      </TooltipProvider>
    )
    expect(screen.getByTestId('row-value').textContent).toBe('Full access')
    expect(screen.getByRole('radio', { name: /Full access/ }).getAttribute('aria-checked')).toBe(
      'true'
    )
  })
})
