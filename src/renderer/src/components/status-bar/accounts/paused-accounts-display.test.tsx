// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { HostSettings } from '../../settings/host-scope/host-settings-read'
import { ManagedDataAccountsSection } from '../../settings/accounts/providers/ManagedDataAccountsSection'
import { useAutomaticAccountSwitching } from '../../settings/accounts/providers/AutomaticAccountSwitchingSetting'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { isAccountPaused, useHostPausedAccounts } from './use-host-paused-accounts'

const hostReads = vi.hoisted(() => {
  const next: Promise<HostSettings>[] = []
  return { next }
})

vi.mock('../../settings/host-scope/host-settings-read', () => ({
  HOST_SETTINGS_TIMEOUT_MS: 15_000,
  readHostSettings: () => ({
    result: hostReads.next.shift() ?? Promise.reject(new Error('no reply')),
    release: () => {}
  })
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({
    opencode: {
      accounts: [{ id: 'work', label: 'Work profile', integrations: [], createdAt: 1 }],
      activeAccountId: null
    }
  })
}))

const initialSettings = useAppStore.getState().settings

afterEach(() => {
  cleanup()
  hostReads.next = []
  useAppStore.setState({ settings: initialSettings })
})

const hostReply = (automaticAccountSwitching: boolean): HostSettings => ({
  // Why Object.assign: hostSettingWrites is wire metadata outside the reply's settings type.
  settings: Object.assign(
    { automaticAccountSwitching, pausedAccounts: { codex: ['backup'] } },
    { hostSettingWrites: ['automaticAccountSwitching', 'pausedAccounts'] }
  )
})

// Why: paused styling follows automatic switching, so a switched-off host shows no paused rows.
it.each([true, false])(
  'with automatic switching %s, a stored pause shows only when on',
  (automaticAccountSwitching) => {
    const settings = {
      ...getDefaultSettings('/fixture'),
      automaticAccountSwitching,
      pausedAccounts: { codex: ['backup'] }
    }
    useAppStore.setState({ settings })

    const popover = renderHook(() => useHostPausedAccounts(null, true))
    expect(isAccountPaused(popover.result.current, 'codex', 'backup')).toBe(
      automaticAccountSwitching
    )

    const pane = renderHook(() =>
      useAutomaticAccountSwitching({
        available: true,
        environmentId: null,
        settings,
        updateSettingsOrThrow: () => {}
      })
    )
    expect(pane.result.current?.pausedAccounts?.isPaused('codex', 'backup') === true).toBe(
      automaticAccountSwitching
    )
  }
)

it('a reopened remote switcher hides the last open pause until a fresh read confirms it', async () => {
  hostReads.next.push(Promise.resolve(hostReply(true)))
  const view = renderHook(({ open }) => useHostPausedAccounts('env-paused', open), {
    initialProps: { open: true }
  })
  await act(async () => {})
  expect(isAccountPaused(view.result.current, 'codex', 'backup')).toBe(true)

  view.rerender({ open: false })
  hostReads.next.push(Promise.reject(new Error('host unreachable')))
  view.rerender({ open: true })
  expect(view.result.current).toBeNull()
  await act(async () => {})
  expect(view.result.current).toBeNull()

  view.rerender({ open: false })
  hostReads.next.push(Promise.resolve(hostReply(false)))
  view.rerender({ open: true })
  await act(async () => {})
  expect(view.result.current).toBeNull()
})

it('Settings marks a paused OpenCode profile only while switching is on', async () => {
  const paused = { isPaused: () => true, toggle: () => {} }
  const view = render(
    <TooltipProvider>
      <ManagedDataAccountsSection
        provider="opencode"
        target={{ kind: 'local' }}
        pausedAccounts={paused}
      />
    </TooltipProvider>
  )
  await screen.findByText('Work profile')
  expect(screen.getByRole('img', { name: 'Paused' })).toBeTruthy()
  view.rerender(
    <TooltipProvider>
      <ManagedDataAccountsSection provider="opencode" target={{ kind: 'local' }} />
    </TooltipProvider>
  )
  expect(screen.queryByRole('img', { name: 'Paused' })).toBeNull()
})

it('keyboard focus on a paused menu row shows why it is paused', async () => {
  render(
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuContent>
          <AccountSwitchRowItem label="Weekend backup" active={false} paused />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  const row = await screen.findByRole('menuitem')
  fireEvent.pointerDown(row)
  act(() => row.focus())
  expect(screen.queryByRole('tooltip')).toBeNull()
  act(() => row.blur())
  fireEvent.keyDown(row, { key: 'ArrowDown' })
  act(() => row.focus())
  expect((await screen.findByRole('tooltip')).textContent).toBe('Paused from automatic switching')
})
