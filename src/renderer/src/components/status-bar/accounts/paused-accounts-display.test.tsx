// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { HostSettings } from '../../settings/host-scope/host-settings-read'
import { ManagedDataAccountsSection } from '../../settings/accounts/providers/ManagedDataAccountsSection'
import { useAutomaticAccountSwitching } from '../../settings/accounts/providers/AutomaticAccountSwitchingSetting'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { isAccountPaused, useHostPausedAccounts } from './use-host-paused-accounts'

type HostReply = { resolve: (reply: HostSettings) => void; reject: (error: Error) => void }

const host = vi.hoisted(() => {
  const pending: HostReply[] = []
  return { pending }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (
    _target: unknown,
    method: string,
    _params: unknown,
    options?: { beforeSend?: () => void }
  ) => {
    if (method !== 'settings.get') {
      return Promise.resolve({
        opencode: {
          accounts: [{ id: 'work', label: 'Work profile', integrations: [], createdAt: 1 }],
          activeAccountId: null
        }
      })
    }
    options?.beforeSend?.()
    return new Promise<HostSettings>((resolve, reject) => host.pending.push({ resolve, reject }))
  }
}))

const initialSettings = useAppStore.getState().settings

afterEach(() => {
  cleanup()
  host.pending.length = 0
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

it('a reopened remote switcher shows pauses only from a read sent after it opened', async () => {
  const view = renderHook(({ open }) => useHostPausedAccounts('env-paused', open), {
    initialProps: { open: true }
  })
  await act(async () => host.pending[0].resolve(hostReply(true)))
  expect(isAccountPaused(view.result.current, 'codex', 'backup')).toBe(true)

  // A retained reply or a failed read on reopen never brings the old pause back.
  view.rerender({ open: false })
  view.rerender({ open: true })
  expect(view.result.current).toBeNull()
  await act(async () => host.pending[1].reject(new Error('host unreachable')))
  expect(view.result.current).toBeNull()

  // A read sent before the close must not answer the next open.
  view.rerender({ open: false })
  view.rerender({ open: true })
  const sentBeforeClose = host.pending[2]
  view.rerender({ open: false })
  view.rerender({ open: true })
  expect(host.pending).toHaveLength(4)
  await act(async () => sentBeforeClose.resolve(hostReply(true)))
  expect(view.result.current).toBeNull()
  await act(async () => host.pending[3].resolve(hostReply(false)))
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

function PausedMenu(): React.JSX.Element {
  const [open, setOpen] = useState(true)
  return (
    <TooltipProvider>
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuContent>
          <AccountSwitchRowItem label="Weekend backup" active={false} paused />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

it('keyboard focus on a paused menu row shows why, and Escape still closes the menu', async () => {
  render(<PausedMenu />)
  const row = await screen.findByRole('menuitem')
  fireEvent.pointerDown(row)
  act(() => row.focus())
  expect(screen.queryByRole('tooltip')).toBeNull()
  act(() => row.blur())
  fireEvent.keyDown(row, { key: 'ArrowDown' })
  act(() => row.focus())
  expect((await screen.findByRole('tooltip')).textContent).toBe('Paused from automatic switching')

  fireEvent.keyDown(row, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  expect(screen.getByRole('menuitem')).toBeTruthy()
  fireEvent.keyDown(row, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull())
})
