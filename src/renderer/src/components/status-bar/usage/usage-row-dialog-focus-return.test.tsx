// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  CodexResetConfirmation,
  CodexResetCredits,
  ResetRowAction
} from '../accounts/CodexResetCredits'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { staticUsageRowParts } from './UsageRowGroup'

const codex: ProviderRateLimits = {
  provider: 'codex',
  status: 'ok',
  session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  error: null,
  updatedAt: 1
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ recordFeatureInteraction: vi.fn(), usagePercentageDisplay: 'used' })
})
afterEach(cleanup)

type HarnessProps = {
  mounted?: boolean
  groupKey?: string
  /** Confirm succeeds and the offer is gone, so the reset action unmounts. */
  confirmRemovesReset?: boolean
}

function Harness({
  mounted = true,
  groupKey = 'a',
  confirmRemovesReset = false
}: HarnessProps): React.JSX.Element {
  // Why keyed: a replaced row starts with its own dialog closed, like a real remount.
  const [openFor, setOpenFor] = useState<string | null>(null)
  const open = openFor === groupKey
  const setOpen = (next: boolean): void => setOpenFor(next ? groupKey : null)
  const [resetPresent, setResetPresent] = useState(true)
  const row = staticUsageRowParts('codex', <span>Codex</span>).withExtraActions(
    resetPresent
      ? [
          <ResetRowAction
            key="reset"
            resetCreditCount={2}
            isRedeemingReset={false}
            onReset={() => setOpen(true)}
          />
        ]
      : []
  )
  return (
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          {mounted ? (
            <ProviderDetailsMenu
              key={groupKey}
              provider={codex}
              submenuRow={row}
              ariaLabel="Open Codex details"
              dialog={
                <CodexResetConfirmation
                  open={open}
                  onOpenChange={setOpen}
                  skipFutureResetConfirm={false}
                  onSkipChange={() => {}}
                  isRedeemingReset={false}
                  onConfirm={() => {
                    if (confirmRemovesReset) {
                      setResetPresent(false)
                    }
                    setOpen(false)
                  }}
                />
              }
            />
          ) : null}
          <DropdownMenuItem>Manage Accounts…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <button type="button">outside</button>
    </TooltipProvider>
  )
}

function describeTarget(target: EventTarget | null): string {
  if (!(target instanceof HTMLElement)) {
    return 'none'
  }
  if (target === document.body) {
    return 'body'
  }
  const action = target.getAttribute('data-usage-row-action')
  if (action) {
    return action
  }
  if (target.hasAttribute('data-usage-row-item')) {
    return 'row'
  }
  if (target.getAttribute('role') === 'menu') {
    return 'menu'
  }
  if (target.closest('[role="dialog"]')) {
    return `dialog:${target.textContent?.trim()}`
  }
  return target.textContent?.trim() ?? target.tagName
}

function recordFocus(): string[] {
  const log: string[] = []
  document.addEventListener('focusin', (event) => log.push(describeTarget(event.target)))
  return log
}

/** Let Radix FocusScope run its deferred (zero-delay) unmount auto-focus. */
async function flushFocusScope(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function openDialogFromReset(): Promise<void> {
  const reset = document.querySelector<HTMLElement>('[data-usage-row-action="reset"]')!
  act(() => reset.focus())
  await act(async () => {
    fireEvent.keyDown(reset, { key: 'Enter' })
  })
  await flushFocusScope()
  expect(screen.getByRole('dialog')).toBeTruthy()
}

it.each([
  ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
  ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })]
])('returns focus to the reset action after %s, once the trap releases', async (_name, close) => {
  render(<Harness />)
  await openDialogFromReset()
  expect(describeTarget(document.activeElement)).toBe('dialog:Cancel')
  const log = recordFocus()
  await act(async () => close())
  await flushFocusScope()
  expect(log).toEqual(['reset'])
})

it('returns focus to the row when Confirm spends the last reset', async () => {
  render(<Harness confirmRemovesReset />)
  await openDialogFromReset()
  const log = recordFocus()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Use reset' })))
  await flushFocusScope()
  expect(log).toEqual(['row'])
})

it('waits for the trap, then moves to the open menu when the row disappears with its dialog', async () => {
  const { rerender } = render(<Harness />)
  await openDialogFromReset()
  const log = recordFocus()
  rerender(<Harness mounted={false} />)
  // Nothing lands on a detached node or in the roster before the trap releases.
  expect(log).toEqual([])
  await flushFocusScope()
  // The roster takes focus; with the keyboard in use, its entry focus hands it on to the first
  // remaining item (logged first because that focus runs inside the roster's own focusin).
  expect(log).toEqual(['Manage Accounts…', 'menu'])
  expect(describeTarget(document.activeElement)).toBe('Manage Accounts…')
})

it('returns to the open roster, not by provider key, when the row is replaced under its dialog', async () => {
  const { rerender } = render(<Harness groupKey="a" />)
  await openDialogFromReset()
  const log = recordFocus()
  rerender(<Harness groupKey="b" />)
  // Nothing moves before the trap releases.
  expect(log).toEqual([])
  await flushFocusScope()
  // The roster takes focus; its keyboard entry focus then picks its first item (here the new row),
  // logged first because it runs inside the roster's own focusin.
  expect(log).toEqual(['row', 'menu'])
  expect(document.querySelector('[role="menu"]')!.contains(document.activeElement)).toBe(true)
})

it('does not take focus back after another owner took it, even once that owner blurs', async () => {
  render(<Harness />)
  await openDialogFromReset()
  const log = recordFocus()
  // Synchronous: the outside focus lands before the trap's deferred return runs.
  act(() => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  const outside = screen.getByRole('button', { name: 'outside' })
  act(() => outside.focus())
  act(() => outside.blur())
  await flushFocusScope()
  expect(log).toEqual(['outside'])
  expect(document.activeElement).toBe(document.body)
})

it('does not return focus into a roster that is closing', async () => {
  render(<Harness />)
  await openDialogFromReset()
  // The modal hides the roster from the accessibility tree, so find it directly.
  document.querySelector('[role="menu"]')!.setAttribute('data-state', 'closed')
  const log = recordFocus()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  await flushFocusScope()
  expect(log).toEqual([])
})

it('lets only the newest dialog opening return focus after a close and reopen', async () => {
  render(<Harness />)
  await openDialogFromReset()
  // Synchronous: reopen before the first dialog's deferred return runs.
  act(() => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  // That older return must not pull focus out of the new dialog.
  const reset = document.querySelector<HTMLElement>('[data-usage-row-action="reset"]')!
  act(() => reset.focus())
  const log = recordFocus()
  act(() => fireEvent.keyDown(reset, { key: 'Enter' }))
  await flushFocusScope()
  expect(log).toEqual(['dialog:Cancel'])
  expect(describeTarget(document.activeElement)).toBe('dialog:Cancel')
  log.length = 0
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))
  await flushFocusScope()
  expect(log).toEqual(['reset'])
})

it('invalidates the old dialog return when the same roster closes and reopens', async () => {
  render(<Harness />)
  await openDialogFromReset()
  const menu = document.querySelector('[role="menu"]')!
  const log = recordFocus()
  act(() => {
    menu.setAttribute('data-state', 'closed')
    menu.setAttribute('data-state', 'open')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })
  await flushFocusScope()
  expect(log).toEqual([])
  expect(document.activeElement).toBe(document.body)
})

it('names the roster reset without visible text, and keeps the labelled footer button', () => {
  render(
    <TooltipProvider>
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          <ResetRowAction resetCreditCount={1} isRedeemingReset={false} onReset={() => {}} />
        </DropdownMenuContent>
      </DropdownMenu>
      <CodexResetCredits
        resetCreditCount={1}
        resetCreditExpiry={null}
        canRedeemReset
        isRedeemingReset={false}
        onReset={() => {}}
      />
    </TooltipProvider>
  )
  const rowReset = document.querySelector<HTMLElement>('[data-usage-row-action="reset"]')!
  expect(rowReset.getAttribute('aria-label')).toBe('Use reset')
  expect(rowReset.textContent).toBe('')
  expect(screen.getByRole('button', { name: 'Use reset' }).textContent).toBe('Use reset')
})
