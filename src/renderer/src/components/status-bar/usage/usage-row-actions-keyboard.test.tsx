// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { UsageRosterPanel } from './UsageRosterPanel'
import { renderStatusBarUsageRow } from './status-bar-usage-row-routes'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

// A fixed far-future reset keeps the rows exhausted regardless of the wall clock.
const FUTURE = Date.UTC(2100, 0, 1)
const noop = (): void => {}
const NOT_REFRESHING: ProviderRateLimits['provider'][] = []

function exhaustedAntigravity(): ProviderRateLimits {
  return {
    provider: 'antigravity',
    status: 'ok',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: FUTURE, resetDescription: null },
    weekly: null,
    error: null,
    updatedAt: 1
  }
}

function grokNetworkError(): ProviderRateLimits {
  return {
    provider: 'grok',
    status: 'error',
    session: null,
    weekly: null,
    error: 'Network unreachable',
    updatedAt: 1,
    usageMetadata: { failureKind: 'network' }
  }
}

function healthyGrok(): ProviderRateLimits {
  return {
    provider: 'grok',
    status: 'ok',
    session: { usedPercent: 20, windowMinutes: 300, resetsAt: FUTURE, resetDescription: null },
    weekly: null,
    error: null,
    updatedAt: 2
  }
}

const ownerUsage: OwnerUsageRateLimits = {
  owner: { target: { kind: 'local' }, wslHostDistro: null },
  rateLimits: createEmptyRateLimitState(),
  accounts: null,
  remoteOwner: null,
  refreshRemote: null
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ recordFeatureInteraction: vi.fn(), usagePercentageDisplay: 'used' })
})
afterEach(cleanup)

function Roster({
  providers,
  onRefreshProvider = noop,
  onOpenProvider = noop,
  refreshing = NOT_REFRESHING,
  actionsAvailable = true,
  routed = true
}: {
  providers: ProviderRateLimits[]
  onRefreshProvider?: (provider: ProviderRateLimits['provider']) => void
  onOpenProvider?: (provider: ProviderRateLimits['provider']) => void
  refreshing?: ProviderRateLimits['provider'][]
  actionsAvailable?: boolean
  /** Production status-bar routes, or the roster's own default rows. */
  routed?: boolean
}): React.JSX.Element {
  return (
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          <UsageRosterPanel
            providers={providers}
            display="used"
            statusBarUsageMode="compact"
            isRefreshing={false}
            actionsAvailable={actionsAvailable}
            onStatusBarUsageModeChange={() => {}}
            onRefresh={() => {}}
            isProviderRefreshing={(provider) => refreshing.includes(provider)}
            onRefreshProvider={onRefreshProvider}
            onOpenProvider={onOpenProvider}
            onSignIn={() => {}}
            canSignIn={() => false}
            onManageAccounts={() => {}}
            onUsageDetails={() => {}}
            renderRow={
              routed
                ? (p, row) => renderStatusBarUsageRow(p, row, ownerUsage, 'Open usage details')
                : undefined
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}

function rowOf(provider: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-usage-row-group="${provider}"] [data-usage-row-item]`
  )
  if (!row) {
    throw new Error(`no row for ${provider}`)
  }
  return row
}

function describeTarget(target: EventTarget | null): string {
  if (!(target instanceof HTMLElement)) {
    return 'none'
  }
  if (target === document.body) {
    return 'body'
  }
  const action = target.getAttribute('data-usage-row-action')
  const group = target.closest('[data-usage-row-group]')?.getAttribute('data-usage-row-group')
  if (action) {
    return `${group}:${action}`
  }
  if (target.hasAttribute('data-usage-row-item')) {
    return `${group}:row`
  }
  if (target.getAttribute('role') === 'menu') {
    return 'menu'
  }
  return target.getAttribute('aria-label') ?? target.textContent?.trim() ?? target.tagName
}

function recordFocus(): string[] {
  const log: string[] = []
  document.addEventListener('focusin', (event) => log.push(describeTarget(event.target)))
  return log
}

/** The focused element, asserted to be an HTML element. */
function focused(): HTMLElement {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) {
    throw new Error('nothing focused')
  }
  return active
}

/** Radix roving focus moves on a timer, so let it run before reading focus. */
async function press(key: string): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

it('puts each eligible row action right after its row in arrow order, both ways', async () => {
  render(<Roster providers={[exhaustedAntigravity(), grokNetworkError()]} />)
  const first = document.querySelector<HTMLElement>('[data-usage-row-item]')!
  const firstKey = first.closest('[data-usage-row-group]')!.getAttribute('data-usage-row-group')
  const secondKey = firstKey === 'antigravity' ? 'grok' : 'antigravity'
  act(() => first.focus())
  const visited = [describeTarget(document.activeElement)]
  for (let i = 0; i < 3; i++) {
    await press('ArrowDown')
    visited.push(describeTarget(document.activeElement))
  }
  expect(visited).toEqual([
    `${firstKey}:row`,
    `${firstKey}:refresh`,
    `${secondKey}:row`,
    `${secondKey}:refresh`
  ])
  await press('ArrowUp')
  await press('ArrowUp')
  expect(describeTarget(document.activeElement)).toBe(`${firstKey}:refresh`)
})

it('keeps Refresh on the Antigravity and generic routes and none on the absence controls', () => {
  const placeholder: ProviderRateLimits = {
    ...grokNetworkError(),
    provider: 'cursor',
    usageMetadata: {
      failureKind: 'network',
      ownerNotSetUp: { kind: 'not-configured', ownerLabel: 'Host', signInSavedHereOnly: false }
    }
  }
  const unverifiable: ProviderRateLimits = {
    ...grokNetworkError(),
    provider: 'deepseek',
    usageMetadata: { failureKind: 'network', unverifiableOwner: true }
  }
  const { rerender } = render(
    <Roster providers={[exhaustedAntigravity(), grokNetworkError(), placeholder, unverifiable]} />
  )
  const actionsOf = (key: string) =>
    Array.from(
      document.querySelectorAll(`[data-usage-row-group="${key}"] [data-usage-row-action]`)
    ).map((node) => node.getAttribute('aria-label'))
  expect(actionsOf('antigravity')).toEqual(['Refresh Antigravity usage'])
  expect(actionsOf('grok')).toEqual(['Refresh Grok usage'])
  expect(actionsOf('cursor')).toEqual([])
  expect(actionsOf('deepseek')).toEqual([])
  // A roster whose owner offers no actions (unreachable remote host) shows none at all.
  rerender(
    <Roster providers={[exhaustedAntigravity(), grokNetworkError()]} actionsAvailable={false} />
  )
  expect(document.querySelectorAll('[data-usage-row-action]')).toHaveLength(0)
})

it('activates an action once on Enter or Space without selecting or opening its row', async () => {
  const onRefreshProvider = vi.fn()
  const onOpenProvider = vi.fn()
  render(
    <Roster
      providers={[grokNetworkError()]}
      onRefreshProvider={onRefreshProvider}
      onOpenProvider={onOpenProvider}
    />
  )
  const row = rowOf('grok')
  act(() => row.focus())
  await press('ArrowDown')
  expect(describeTarget(document.activeElement)).toBe('grok:refresh')
  await press('Enter')
  await press(' ')
  expect(onRefreshProvider.mock.calls).toEqual([['grok'], ['grok']])
  expect(onOpenProvider).not.toHaveBeenCalled()
  expect(row.getAttribute('data-state')).toBe('closed')
  expect(screen.getByRole('menu')).toBeTruthy()
  // ArrowRight belongs to the row: the action never opens the row's submenu.
  await press('ArrowRight')
  expect(row.getAttribute('data-state')).toBe('closed')
  expect(describeTarget(document.activeElement)).toBe('grok:refresh')
})

it('ignores Space during typeahead and a release that began on the row', async () => {
  const onRefreshProvider = vi.fn()
  render(<Roster providers={[grokNetworkError()]} onRefreshProvider={onRefreshProvider} />)
  const row = rowOf('grok')
  act(() => row.focus())
  await press('ArrowDown')
  const action = focused()
  expect(describeTarget(action)).toBe('grok:refresh')
  await press('x')
  await press(' ')
  expect(onRefreshProvider).not.toHaveBeenCalled()
  fireEvent.pointerDown(row, { pointerType: 'mouse', button: 0 })
  fireEvent.pointerUp(action, { pointerType: 'mouse', button: 0 })
  expect(onRefreshProvider).not.toHaveBeenCalled()
  fireEvent.click(action)
  expect(onRefreshProvider).toHaveBeenCalledTimes(1)
})

it('keeps a pending action focusable and in arrow order, but inert', async () => {
  const onRefreshProvider = vi.fn()
  render(
    <Roster
      providers={[grokNetworkError(), exhaustedAntigravity()]}
      onRefreshProvider={onRefreshProvider}
      refreshing={['grok']}
    />
  )
  act(() => rowOf('grok').focus())
  await press('ArrowDown')
  const action = focused()
  expect(describeTarget(action)).toBe('grok:refresh')
  expect(action.getAttribute('aria-disabled')).toBe('true')
  await press('Enter')
  expect(onRefreshProvider).not.toHaveBeenCalled()
  // Arrow order continues to whatever menu item follows the action.
  const items = Array.from(document.querySelectorAll<HTMLElement>('[data-radix-collection-item]'))
  const next = items[items.indexOf(action) + 1]
  expect(next).toBeTruthy()
  await press('ArrowDown')
  expect(document.activeElement).toBe(next)
})

it.each([true, false])(
  'returns focus to the row when a focused action disappears (routed=%s)',
  async (routed) => {
    const { rerender } = render(<Roster providers={[grokNetworkError()]} routed={routed} />)
    act(() => rowOf('grok').focus())
    await press('ArrowDown')
    expect(describeTarget(document.activeElement)).toBe('grok:refresh')
    const log = recordFocus()
    rerender(<Roster providers={[healthyGrok()]} routed={routed} />)
    expect(log).toEqual(['grok:row'])
    expect(describeTarget(document.activeElement)).toBe('grok:row')
  }
)

it('moves keyboard focus past a departing row instead of back into it', async () => {
  const { rerender } = render(<Roster providers={[grokNetworkError(), exhaustedAntigravity()]} />)
  act(() => rowOf('grok').focus())
  await press('ArrowDown')
  expect(describeTarget(document.activeElement)).toBe('grok:refresh')
  // The roster's keyboard entry focus would hand focus back to the departing Refresh.
  const group = document.querySelector('[data-usage-row-group="grok"]')!
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  const next = items.find(
    (item) =>
      !group.contains(item) &&
      (group.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  )
  expect(next).toBeTruthy()
  const log = recordFocus()
  rerender(<Roster providers={[exhaustedAntigravity()]} />)
  // Focus stays in the open roster (the menu, or the next item if its entry focus bounces back).
  const menu = screen.getByRole('menu')
  const active = document.activeElement
  expect(active === menu || active === next).toBe(true)
  expect(active?.isConnected).toBe(true)
  expect(log).not.toContain('body')
})

it('moves focus to the open menu when a focused row disappears, and not while it closes', async () => {
  const { rerender } = render(<Roster providers={[grokNetworkError(), exhaustedAntigravity()]} />)
  act(() => rowOf('grok').focus())
  const log = recordFocus()
  rerender(<Roster providers={[exhaustedAntigravity()]} />)
  expect(log).toEqual(['menu'])
  expect(describeTarget(document.activeElement)).toBe('menu')

  act(() => rowOf('antigravity').focus())
  await press('ArrowDown')
  expect(describeTarget(document.activeElement)).toBe('antigravity:refresh')
  // Logically closed but still attached for its exit animation: the roster must not take focus.
  screen.getByRole('menu').setAttribute('data-state', 'closed')
  log.length = 0
  rerender(<Roster providers={[]} />)
  expect(log.filter((entry) => entry !== 'body')).toEqual([])
})
