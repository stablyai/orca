// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { UsageLimitFixtureProviders } from './native-chat-usage-limit-fixture-state'
import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import { isLocalCodexAccountTarget } from './native-chat-usage-limit-actions-context'
import { NativeChatUsageLimitCard } from './NativeChatUsageLimitCard'

const spies = vi.hoisted(() => ({ windows: vi.fn(), reset: vi.fn(), notices: vi.fn() }))
vi.mock('@/runtime/hosts/capabilities/windows-terminal-capabilities', () => ({
  useWindowsTerminalCapabilities: spies.windows
}))
vi.mock('@/components/status-bar/accounts/use-codex-reset-action', () => ({
  useCodexResetAction: spies.reset
}))
vi.mock('@/lib/agent-session/accounts/codex/codex-session-restart', () => ({
  markLiveCodexSessionsForRestart: spies.notices,
  resolveCodexRestartPromptAccountLabel: () => ''
}))
const base = { createdAt: 0, updatedAt: 0, lastAuthenticatedAt: 0 }
const roster = {
  activeAccountId: null,
  activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'wsl' } },
  accounts: [
    { ...base, id: 'team', email: 'Team' },
    { ...base, id: 'wsl', email: 'Guest', managedHomeRuntime: 'wsl' as const, wslDistro: 'Ubuntu' }
  ]
}
const managed = {
  ...roster,
  activeAccountId: 'team',
  activeAccountIdsByRuntime: { ...roster.activeAccountIdsByRuntime, host: 'team' }
}
const list = vi.fn(async (): Promise<CodexRateLimitAccountsState> => roster)
const select = vi.fn(async (): Promise<CodexRateLimitAccountsState> => managed)
const refresh = vi.fn(async () => {})
const inactive = vi.fn()
beforeEach(() => {
  vi.spyOn(toast, 'error').mockReturnValue('error')
  Object.assign(window, { api: { codexAccounts: { list, select } } })
  useAppStore.setState({
    settings: getDefaultSettings('/fixture'),
    fetchSettings: refresh,
    fetchInactiveCodexAccountUsage: inactive,
    rateLimits: createEmptyRateLimitState({ codexTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' } })
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
function card(resetIn: number, actionable = true, closing = false) {
  return (
    <TooltipProvider>
      <UsageLimitFixtureProviders active state={{ agent: 'Codex', resetIn, account: 'switch' }}>
        {(block) =>
          block.failure && (
            <NativeChatUsageLimitCard
              block={block}
              failure={block.failure}
              agentName="Codex"
              actionable={actionable}
              closing={closing}
              portalOwnerId="test"
              onSummary={() => {}}
            />
          )
        }
      </UsageLimitFixtureProviders>
    </TooltipProvider>
  )
}
function trigger() {
  return screen.getByRole('button', { name: 'Switch Codex account' })
}
async function open() {
  fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false })
  return screen.findByRole('menuitem', { name: 'Team' })
}
it('loads only on open, keeps host scope with WSL usage and preserves focus across readiness', async () => {
  const { rerender } = render(card(60))
  const button = trigger()
  for (const spy of [list, inactive, spies.windows, spies.reset]) {
    expect(spy).not.toHaveBeenCalled()
  }
  expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
  const team = await open()
  expect(list).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Guest')).toBeNull()
  expect(team.closest('[data-usage-limit-portal="test"]')).toBeTruthy()
  team.focus()
  rerender(card(-2))
  expect(trigger()).toBe(button)
  expect(document.activeElement).toBe(team)
  rerender(card(-2, false, true))
  expect(screen.queryByRole('menu')).toBeNull()
  expect(button.getAttribute('aria-disabled')).toBe('true')
})
it('holds Continue after dismissal and records the host switch even if refresh fails', async () => {
  const gate = Promise.withResolvers<void>()
  select.mockImplementationOnce(async () => {
    await gate.promise
    return managed
  })
  refresh.mockRejectedValueOnce(new Error('refresh'))
  render(card(-2))
  fireEvent.click(await open())
  await waitFor(() =>
    expect(select).toHaveBeenCalledWith({ accountId: 'team', runtime: 'host', wslDistro: null })
  )
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(true)
  expect(trigger().getAttribute('aria-disabled')).toBe('true')
  gate.resolve()
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Account switched'))
  )
  expect(refresh).toHaveBeenCalledExactlyOnceWith({ throwOnError: true })
  expect(spies.notices).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      previousAccountId: null,
      nextAccountId: 'team',
      target: { runtime: 'host', wslDistro: null }
    })
  )
  expect(select).toHaveBeenCalledTimes(1)
})
it('reports a rejected selection without running post-commit steps', async () => {
  select.mockRejectedValueOnce(new Error('select'))
  render(card(30))
  fireEvent.click(await open())
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Couldn’t switch'))
  )
  expect(refresh).not.toHaveBeenCalled()
  expect(spies.notices).not.toHaveBeenCalled()
})

it('keeps a remote host capability out of the local picker', () => {
  const local = { kind: 'local' } as const
  const directory = { runtimeEnvironmentId: null, worktreePath: 'C:/work' }
  expect(isLocalCodexAccountTarget(local, directory, null)).toBe(true)
  expect(
    isLocalCodexAccountTarget({ kind: 'environment', environmentId: 'remote' }, directory, null)
  ).toBe(false)
  expect(isLocalCodexAccountTarget(local, directory, 'Ubuntu')).toBe(false)
  for (const worktreePath of ['//wsl.localhost/Ubuntu/work', '//files/share/work']) {
    expect(isLocalCodexAccountTarget(local, { ...directory, worktreePath }, null)).toBe(false)
  }
})

it('returns to System default without clearing the guest selection', async () => {
  list.mockResolvedValueOnce(managed)
  select.mockResolvedValueOnce(roster)
  render(card(60))
  fireEvent.pointerDown(trigger(), { button: 0, ctrlKey: false })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'System default' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  expect(select).toHaveBeenCalledExactlyOnceWith({
    runtime: 'host',
    accountId: null,
    wslDistro: null
  })
  expect(spies.notices).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ nextAccountId: null, clearsEveryWslDistro: false })
  )
})
