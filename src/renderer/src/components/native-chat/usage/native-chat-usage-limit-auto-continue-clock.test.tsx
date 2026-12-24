// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { UsageLimitAutoContinueTool } from './NativeChatUsageLimitRowControls'
import { UsageLimitAutoSwitchButton } from './NativeChatUsageLimitAutoSwitchButton'
import {
  useLocalSwitchableAccountEvidence,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'

const originalStore = useAppStore.getState()
const openSettingsPage = vi.fn()
const updateSettings = vi.fn(() => Promise.resolve())

function setSettingOn(on: boolean): void {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      nativeChatAutoContinueAfterUsageLimit: on,
      automaticAccountSwitching: false
    }
  })
}

beforeEach(() => {
  useAppStore.setState({ openSettingsTarget: vi.fn(), openSettingsPage, updateSettings })
  setSettingOn(true)
})

afterEach(() => {
  cleanup()
  useAppStore.setState(originalStore, true)
  vi.clearAllMocks()
})

function clock(auto: NativeChatUsageLimitAutoContinueState): HTMLElement {
  render(
    <TooltipProvider>
      <UsageLimitAutoContinueTool auto={auto} autoTime="3:00 PM" />
    </TooltipProvider>
  )
  return screen.getByRole('button')
}

it('turns a cancelled cut back on in the chat instead of opening Settings', () => {
  const resume = vi.fn()
  const button = clock({ kind: 'cancelled', resume })

  fireEvent.click(button)

  expect(resume).toHaveBeenCalledTimes(1)
  expect(updateSettings).not.toHaveBeenCalled()
  expect(openSettingsPage).not.toHaveBeenCalled()
})

it('turns the setting on too when a cancelled cut is re-armed with the setting off', () => {
  setSettingOn(false)
  const resume = vi.fn()

  fireEvent.click(clock({ kind: 'cancelled', resume }))

  expect(updateSettings).toHaveBeenCalledWith({ nativeChatAutoContinueAfterUsageLimit: true })
  expect(resume).toHaveBeenCalledTimes(1)
  expect(openSettingsPage).not.toHaveBeenCalled()
})

it('opens Settings for a cut Orca stopped retrying, which the chat cannot turn back on', () => {
  fireEvent.click(clock({ kind: 'cancelled' }))

  expect(openSettingsPage).toHaveBeenCalledTimes(1)
})

it.each([
  [
    'a scheduled time',
    { kind: 'scheduled', resetsAt: 1, cancel: () => {} },
    'Continues at 3:00 PM'
  ],
  ['nothing scheduled', { kind: 'off' }, 'Continue automatically']
] as const)('names when the chat goes on, not a switch, with %s', (_, auto, name) => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), automaticAccountSwitching: true }
  })
  render(
    <TooltipProvider>
      <UsageLimitAutoContinueTool auto={auto} autoTime="3:00 PM" canAutoSwitch />
    </TooltipProvider>
  )
  expect(screen.getByRole('button', { name })).toBeTruthy()
})

const team = {
  id: 'team',
  email: 'team@example.test',
  managedHomePath: '/team',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
}
it.each([
  ['System default with one destination', null, [team], [], true],
  ['no saved account', null, [], [], false],
  ['only the selected account', 'team', [team], [], false],
  ['a stale selection', 'gone', [team, { ...team, id: 'second' }], [], false],
  ['a paused destination', null, [team], ['team'], false],
  ['a WSL destination', null, [{ ...team, managedHomeRuntime: 'wsl' as const }], [], false],
  [
    'a UNC destination',
    null,
    [{ ...team, managedHomePath: '\\\\wsl.localhost\\Ubuntu\\team' }],
    [],
    false
  ],
  ['a second managed account', 'team', [team, { ...team, id: 'second' }], [], true]
] as const)('checks Codex switching with %s', (_, host, accounts, paused, expected) => {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      codexManagedAccounts: [...accounts],
      activeCodexManagedAccountIdsByRuntime: { host, wsl: {} },
      pausedAccounts: { codex: [...paused] }
    }
  })
  const { result } = renderHook(() =>
    useLocalSwitchableAccountEvidence({ enabled: true, provider: 'codex' })
  )
  expect(result.current).toBe(expected)
})

it.each([true, false])(
  'turns Auto-switch on in one click and rearms only after the save lands (saved: %s)',
  async (saved) => {
    const resume = vi.fn()
    const pending = Promise.withResolvers<void>()
    const save = vi.fn(() => pending.promise)
    useAppStore.setState({ updateSettingsOrThrow: save })
    render(
      <TooltipProvider>
        <UsageLimitAutoSwitchButton auto={{ kind: 'off', resume }} />
      </TooltipProvider>
    )
    const control = screen.getByRole('switch', { name: 'Auto-switch' })
    expect(control.getAttribute('aria-checked')).toBe('false')
    fireEvent.keyDown(document, { key: 'Tab' })
    control.focus()
    const tooltip = await screen.findByRole('tooltip')
    expect(control.getAttribute('aria-describedby')).toBe(tooltip.id)
    expect(control.dataset.state).toBe('unchecked')
    fireEvent.click(control)
    expect(control.getAttribute('aria-disabled')).toBe('true')
    expect(control.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(control)
    expect(save).toHaveBeenCalledTimes(1)
    expect(resume).not.toHaveBeenCalled()
    if (saved) {
      pending.resolve()
    } else {
      pending.reject(new Error('Save failed'))
    }
    await waitFor(() => expect(control.hasAttribute('aria-disabled')).toBe(false))
    expect(document.activeElement).toBe(control)
    expect(resume).toHaveBeenCalledTimes(saved ? 1 : 0)
    expect(save).toHaveBeenCalledWith({ automaticAccountSwitching: true })
  }
)

it('turns Auto-switch off back to resuming at the reset without rearming', async () => {
  const resume = vi.fn()
  const save = vi.fn(() => Promise.resolve())
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), automaticAccountSwitching: true },
    updateSettingsOrThrow: save
  })
  render(
    <TooltipProvider>
      <UsageLimitAutoSwitchButton auto={{ kind: 'off', resume }} />
    </TooltipProvider>
  )
  const control = screen.getByRole('switch', { name: 'Auto-switch' })
  expect(control.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(control)
  await waitFor(() => expect(control.hasAttribute('aria-disabled')).toBe(false))
  expect(save).toHaveBeenCalledWith({
    nativeChatAutoContinueAfterUsageLimit: true,
    automaticAccountSwitching: false
  })
  expect(resume).not.toHaveBeenCalled()
})
