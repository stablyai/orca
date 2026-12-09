// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { BotAgentLaunchPicker, type BotAgentSetup } from './BotAgentLaunchPicker'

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
vi.mock('@/runtime/agent-launch-settings/agent-launch-settings-transport', () => ({
  readHostAgentLaunchDefaults: vi.fn(async () => null),
  readHostAgentLaunchSettings: (owner: unknown, signal: AbortSignal) =>
    readHostSettings(owner, signal),
  subscribeHostAgentLaunchSettings: () => () => {}
}))
vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: () => () => {}
}))

const PAIRED_HOST_ID = toRuntimeExecutionHostId('env1')

function makeSettledModel(hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID): NewTabAgentMenuModel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides the fields read by BotAgentLaunchPicker and AgentLaunchPicker.
  return {
    state: 'settled',
    rows: [
      {
        kind: 'chat',
        agent: 'claude',
        provider: 'claude',
        ready: true,
        executionHostId: hostId
      },
      {
        kind: 'chat',
        agent: 'codex',
        provider: 'codex',
        ready: true,
        executionHostId: hostId
      }
    ],
    detection: {
      detectedIds: ['claude', 'codex'],
      installedIds: ['claude', 'codex']
    },
    defaultTuiAgent: 'claude',
    pickerContext: {
      key: `bot:${hostId}`,
      executionHostId: hostId,
      workspace: { kind: 'folder', executionHostId: hostId },
      settings: useAppStore.getState().settings
    }
  } as unknown as NewTabAgentMenuModel
}

function setLocalPermission(
  agentPermissionDefault: 'own' | 'ask' | 'accept-edits' | 'auto' | 'full-access'
): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hook reads only agentPermissionDefault, agentPermissionOverrides and nativeChatPermissionMode.
    settings: { agentPermissionDefault, agentPermissionOverrides: {} } as never
  })
}

async function openPickerDropdown(): Promise<void> {
  const trigger = document.querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')
  expect(trigger).toBeTruthy()
  fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false })
  await act(async () => {
    await Promise.resolve()
  })
}

async function openPermissionDropdown(agentName: string): Promise<HTMLButtonElement> {
  const button = screen.getByRole('button', { name: `${agentName} permissions` })
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false })
  await act(async () => {
    await Promise.resolve()
  })
  return button
}

beforeEach(() => {
  hostOffline.current = false
  hostLabel.current = null
  readHostSettings.mockReset()
  setLocalPermission('auto')
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hook reads id and createdAt only.
    runtimeEnvironments: [{ id: 'env1', createdAt: 1 }] as never
  })
})

afterEach(() => {
  cleanup()
})

describe('BotAgentLaunchPicker default permission wording', () => {
  it('shows resolved mode with Default badge and tooltip instead of Same as chats', async () => {
    const setup: BotAgentSetup = { agent: 'claude' }
    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={LOCAL_EXECUTION_HOST_ID}
          model={makeSettledModel(LOCAL_EXECUTION_HOST_ID)}
          choices={['claude', 'codex']}
          value={setup}
          onChange={() => {}}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()

    expect(screen.queryByText(/Same as chats/i)).toBeNull()
    const permTrigger = screen.getByRole('button', { name: 'Claude permissions' })
    expect(permTrigger.textContent).toContain('Default')
    expect(permTrigger.textContent).toContain('Approve for me')
    expect(permTrigger.getAttribute('aria-description')).toBe('From Settings → Agents')

    await openPermissionDropdown('Claude')
    const defaultRadio = screen.getByRole('menuitemradio', { name: /Approve for me.*Default/ })
    expect(defaultRadio.getAttribute('aria-checked')).toBe('true')
  })

  it('reads paired host settings (never desktop) and puts fallback details in the Default tooltip', async () => {
    setLocalPermission('full-access')
    hostLabel.current = 'studio-mini'
    readHostSettings.mockResolvedValue({
      agentPermission: { default: 'accept-edits', overrides: {} }
    })

    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={PAIRED_HOST_ID}
          model={makeSettledModel(PAIRED_HOST_ID)}
          choices={['claude', 'codex']}
          value={{ agent: 'codex' }}
          onChange={() => {}}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()

    const expectedTooltip =
      'From Settings → Agents on studio-mini. Codex has no Accept edits, so it starts in Ask for approval.'
    const permTrigger = screen.getByRole('button', { name: 'Codex permissions' })
    expect(permTrigger.textContent).toContain('Default')
    expect(permTrigger.textContent).toContain('Ask for approval')
    expect(permTrigger.getAttribute('aria-description')).toBe(expectedTooltip)
  })

  it('shows Own settings with Default badge when host uses own settings', async () => {
    setLocalPermission('own')

    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={LOCAL_EXECUTION_HOST_ID}
          model={makeSettledModel(LOCAL_EXECUTION_HOST_ID)}
          choices={['claude', 'codex']}
          value={{ agent: 'claude' }}
          onChange={() => {}}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()

    const permTrigger = screen.getByRole('button', { name: 'Claude permissions' })
    expect(permTrigger.textContent).toContain('Default')
    expect(permTrigger.textContent).toContain('Own settings')
    expect(permTrigger.textContent).not.toContain("Use Claude's own settings")
  })

  it('shows "<host> offline" without a Default badge on the trigger when paired host is offline', async () => {
    setLocalPermission('full-access')
    hostOffline.current = true
    hostLabel.current = 'studio-mini'

    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={PAIRED_HOST_ID}
          model={makeSettledModel(PAIRED_HOST_ID)}
          choices={['claude', 'codex']}
          value={{ agent: 'claude' }}
          onChange={() => {}}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()

    const permTrigger = screen.getByRole('button', { name: 'Claude permissions' })
    expect(permTrigger.textContent).toContain('studio-mini offline')
    expect(permTrigger.textContent).not.toContain('Default')
    expect(permTrigger.textContent).not.toContain('Full access')
    expect(permTrigger.textContent).not.toContain('Own settings')
    expect(permTrigger.getAttribute('aria-description')).toBeNull()

    await openPermissionDropdown('Claude')
    const defaultRadio = screen.getByRole('menuitemradio', { name: /studio-mini offline.*Default/ })
    expect(defaultRadio.getAttribute('aria-checked')).toBe('true')
  })

  it('omits Default badge on trigger when pinned and clears permissionMode when selecting default', async () => {
    const onChange = vi.fn()
    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={LOCAL_EXECUTION_HOST_ID}
          model={makeSettledModel(LOCAL_EXECUTION_HOST_ID)}
          choices={['claude', 'codex']}
          value={{ agent: 'claude', permissionMode: 'full-access' }}
          onChange={onChange}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()

    const permTrigger = screen.getByRole('button', { name: 'Claude permissions' })
    expect(permTrigger.textContent).toContain('Full access')
    expect(permTrigger.textContent).not.toContain('Default')
    expect(permTrigger.getAttribute('aria-description')).toBeNull()

    await openPermissionDropdown('Claude')
    const defaultRadio = screen.getByRole('menuitemradio', { name: /Approve for me.*Default/ })
    expect(defaultRadio.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(defaultRadio)
    expect(onChange).toHaveBeenCalledWith({ agent: 'claude' }, true)
  })
})
