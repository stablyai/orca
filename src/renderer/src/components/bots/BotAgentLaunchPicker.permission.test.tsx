// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import { readHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { BotAgentLaunchPicker, type BotAgentSetup } from './BotAgentLaunchPicker'

const { hostOffline, hostLabel, callRuntimeRpcMock } = vi.hoisted(() => {
  const label: { current: string | null } = { current: null }
  return {
    hostOffline: { current: false },
    hostLabel: label,
    callRuntimeRpcMock: vi.fn()
  }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async () => true)
}))

vi.mock('@/lib/bot-host-views', () => ({
  useBotHostOffline: () => hostOffline.current
}))
vi.mock('@/components/bots/use-bot-host-label', () => ({
  useBotHostLabel: () => hostLabel.current,
  useBotComputerLabel: () => hostLabel.current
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
      },
      {
        kind: 'chat',
        agent: 'pi',
        provider: 'pi',
        ready: true,
        executionHostId: hostId
      }
    ],
    detection: {
      detectedIds: ['claude', 'codex', 'pi'],
      installedIds: ['claude', 'codex', 'pi']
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
  // The open menu loads apart from the trigger; settle that chunk as the app's mount preload does.
  await act(async () => {
    await import('@/components/agent/AgentLaunchPickerPopupBody')
  })
  fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false })
  await act(async () => {
    await Promise.resolve()
  })
}

async function openPermissionDropdown(agentName: string): Promise<HTMLElement> {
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
  callRuntimeRpcMock.mockReset()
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
    expect(defaultRadio.getAttribute('aria-description')).toBe('From Settings → Agents')
  })

  it('reads paired host settings (never desktop) and puts fallback details in the Default tooltip', async () => {
    setLocalPermission('full-access')
    hostLabel.current = 'studio-mini'
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) =>
      method === 'settings.getAgentLaunch'
        ? { settings: { agentPermission: { default: 'accept-edits', overrides: {} } } }
        : { origin: 'unknown', settings: {} }
    )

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
    callRuntimeRpcMock.mockRejectedValue(new Error('offline'))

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
    expect(defaultRadio.getAttribute('aria-description')).toBe('From Settings → Agents')
    fireEvent.click(defaultRadio)
    expect(onChange).toHaveBeenCalledWith({ agent: 'claude' }, true)
  })

  it('shows disabled Full access for no-approval agents like Pi instead of Same as all agents', async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={LOCAL_EXECUTION_HOST_ID}
          model={makeSettledModel(LOCAL_EXECUTION_HOST_ID)}
          choices={['claude', 'codex', 'pi']}
          value={{ agent: 'pi' }}
          onChange={() => {}}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()

    const permTrigger = screen.getByRole('button', { name: 'Pi permissions' })
    expect(permTrigger.hasAttribute('disabled')).toBe(true)
    expect(permTrigger.textContent).toContain('Full access')
    expect(permTrigger.textContent).not.toContain('Same as all agents')
    expect(permTrigger.textContent).not.toContain('Default')
  })

  it('does not linearly scan runtimeEnvironments on unrelated store writes', async () => {
    let idReads = 0
    const environments = Array.from({ length: 100 }, (_, index) => {
      const id = index === 50 ? 'env1' : `env-${index}`
      return {
        get id() {
          idReads += 1
          return id
        },
        createdAt: 1
      }
    })
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test measures catalog index reads only.
      runtimeEnvironments: environments as never
    })
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) =>
      method === 'settings.getAgentLaunch'
        ? { settings: { agentPermission: { default: 'auto', overrides: {} } } }
        : { origin: 'unknown', settings: {} }
    )

    render(
      <TooltipProvider delayDuration={0}>
        <BotAgentLaunchPicker
          hostId={PAIRED_HOST_ID}
          model={makeSettledModel(PAIRED_HOST_ID)}
          choices={['claude']}
          value={{ agent: 'claude' }}
          onChange={() => {}}
        />
      </TooltipProvider>
    )

    await openPickerDropdown()
    const readsAfterIndex = idReads

    for (let i = 0; i < 50; i += 1) {
      act(() => {
        useAppStore.setState({ activeWorktreeId: `wt-${i}` })
      })
    }

    expect(idReads).toBe(readsAfterIndex)
  })

  it('deduplicates concurrent readHostAgentLaunchSettings RPCs and preserves surviving callers on abort', async () => {
    callRuntimeRpcMock.mockReset()
    let resolveRpc!: (value: {
      settings: { agentPermission: { default: string; overrides: Record<string, never> } }
    }) => void
    callRuntimeRpcMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve
        })
    )

    const owner = { environmentId: 'env-dedup', pairingRevision: 1 }
    const abortA = new AbortController()
    const abortB = new AbortController()

    const readA = readHostAgentLaunchSettings(owner, abortA.signal)
    const readB = readHostAgentLaunchSettings(owner, abortB.signal)

    await act(async () => {
      await Promise.resolve()
    })
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

    // Aborting one caller must reject it without cancelling the surviving caller's shared RPC.
    abortA.abort(new DOMException('Aborted', 'AbortError'))
    await expect(readA).rejects.toThrow()

    resolveRpc({ settings: { agentPermission: { default: 'auto', overrides: {} } } })
    await expect(readB).resolves.toEqual({
      agentPermission: { default: 'auto', overrides: {} }
    })

    // A rejected shared read must clean up without emitting an unhandled rejection.
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      callRuntimeRpcMock.mockRejectedValueOnce(new Error('rpc_failed'))
      await expect(
        readHostAgentLaunchSettings({ environmentId: 'env-fail', pairingRevision: 1 })
      ).rejects.toThrow('rpc_failed')
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
