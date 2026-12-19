// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  NativeChatWorkerDockFrame,
  useWorkerDockStructuralValue
} from './NativeChatWorkerDockFrame'
import { WorkerDockRow, type WorkerDockRowView } from './WorkerDockRow'

afterEach(cleanup)
const running: WorkerDockRowView = {
  id: 'home/source/worker/attempt-1',
  dispatchId: 'attempt-1',
  source: 'source',
  kind: 'worker',
  name: 'Verifier',
  title: 'Review journal',
  model: null,
  state: 'running',
  changedAt: null,
  startedAt: null,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}
function HeldRow({
  row,
  action
}: {
  row: WorkerDockRowView
  action: (row: WorkerDockRowView, kind: 'stop' | 'clear' | 'dismiss') => void
}) {
  return (
    <WorkerDockRow
      row={useWorkerDockStructuralValue(row)}
      mixed={false}
      visible
      pending={false}
      onOpen={() => {}}
      onAction={action}
    />
  )
}
it('keeps the pressed Stop intent when that attempt fails before pointerup', () => {
  const action = vi.fn()
  const tree = (row: WorkerDockRowView) => (
    <TooltipProvider>
      <NativeChatWorkerDockFrame>
        <HeldRow row={row} action={action} />
      </NativeChatWorkerDockFrame>
    </TooltipProvider>
  )
  const { rerender } = render(tree(running))
  const target = screen.getByRole('button', { name: 'Stop Verifier · Review journal' })
  fireEvent.pointerDown(target, { button: 0, pointerId: 1 })
  rerender(tree({ ...running, state: 'failed', settlement: 'failure-1', stoppable: false }))
  expect(screen.getByRole('button', { name: 'Stop Verifier · Review journal' })).toBe(target)
  fireEvent.pointerUp(target, { pointerId: 1 })
  fireEvent.click(target)
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ dispatchId: 'attempt-1', settlement: null }),
    'stop'
  )
})
it.each([
  ['a saving row', { ...running, state: 'saving' as const, stoppable: false }],
  ['a remote worker', { ...running, ownerActionsAvailable: false }],
  ['a failure with nothing to acknowledge', { ...running, state: 'failed' as const }],
  [
    'a remote failure',
    { ...running, state: 'failed' as const, settlement: 'failure-1', ownerActionsAvailable: false }
  ]
])('shows no Stop or Clear for %s, which has nothing it can do here', (_name, row) => {
  render(
    <TooltipProvider>
      <WorkerDockRow
        row={row}
        mixed={false}
        visible
        pending={false}
        onOpen={() => {}}
        onAction={() => {}}
      />
    </TooltipProvider>
  )
  expect(screen.queryByRole('button', { name: /^(Stop|Clear) Verifier/ })).toBeNull()
})

it('keeps a focused Stop unavailable when its accepted failure arrives', () => {
  const action = vi.fn()
  const tree = (row: WorkerDockRowView) => (
    <TooltipProvider>
      <WorkerDockRow
        row={row}
        mixed={false}
        visible
        pending={false}
        onOpen={() => {}}
        onAction={action}
      />
    </TooltipProvider>
  )
  const { rerender } = render(tree(running))
  const target = screen.getByRole('button', { name: /^Stop Verifier/ })
  act(() => target.focus())
  rerender(tree({ ...running, state: 'failed', settlement: 'failure-1', stoppable: false }))
  expect(screen.getByRole('button', { name: /^Stop Verifier/ })).toBe(target)
  expect(target).toHaveFocus()
  expect(target).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(target)
  expect(action).not.toHaveBeenCalled()
})

it('locks Dismissing copy to pendingAction without leaking after rejected dismiss or clear', () => {
  const command: WorkerDockRowView = {
    ...running,
    id: 'cmd-1',
    kind: 'command',
    name: 'Command',
    title: 'sleep 120',
    stoppable: false,
    dismissible: true,
    providerId: 'acp-task:sh_1'
  }
  const tree = (row: WorkerDockRowView, pending: boolean, pendingAction?: 'stop' | 'dismiss') => (
    <TooltipProvider delayDuration={0}>
      <WorkerDockRow
        row={row}
        mixed={false}
        visible
        pending={pending}
        pendingAction={pendingAction}
        onOpen={() => {}}
        onAction={() => {}}
      />
    </TooltipProvider>
  )
  const { rerender } = render(tree(command, false))
  const button = screen.getByRole('button', { name: 'Dismiss Command · sleep 120' })

  // 1) Click Dismiss with no transition into pending (e.g. sync early return), then external Stop.
  fireEvent.click(button)
  rerender(tree({ ...command, stoppable: true, dismissible: false }, true, 'stop'))
  expect(button).toHaveAttribute('aria-label', expect.stringContaining('Stopping…'))
  expect(button).not.toHaveAttribute('aria-label', expect.stringContaining('Dismissing…'))

  // 2) Active Dismiss: blur and flip to stoppable while pending; label stays Dismissing….
  rerender(tree(command, true, 'dismiss'))
  act(() => button.blur())
  rerender(tree({ ...command, stoppable: true, dismissible: false }, true, 'dismiss'))
  expect(button).toHaveAttribute('aria-label', expect.stringContaining('Dismissing…'))
  expect(button).not.toHaveAttribute('aria-label', expect.stringContaining('Stopping…'))

  // Once pending clears, the button switches to Stop.
  rerender(tree({ ...command, stoppable: true, dismissible: false }, false))
  expect(button).toHaveAttribute('aria-label', 'Stop Command · sleep 120')

  // 3) Clicking Clear does not pollute a subsequent pending Stop.
  const failedRow: WorkerDockRowView = {
    ...running,
    state: 'failed',
    settlement: 'err-1',
    stoppable: false
  }
  rerender(tree(failedRow, false))
  fireEvent.click(screen.getByRole('button', { name: 'Clear Verifier' }))
  rerender(tree(running, true, 'stop'))
  expect(screen.getByRole('button', { name: /Stopping…/ })).toBeInTheDocument()
})

function rowText(row: WorkerDockRowView) {
  render(
    <TooltipProvider>
      <WorkerDockRow
        row={row}
        mixed={false}
        visible
        pending={false}
        onOpen={() => {}}
        onAction={() => {}}
      />
    </TooltipProvider>
  )
  const open = document.querySelector('[data-worker-dock-open]')!
  return { text: open.textContent, label: open.getAttribute('aria-label') }
}

it('draws a plain running worker with no note as one line', () => {
  expect(rowText({ ...running, agent: 'claude' }).text).toBe('Review journal')
})

it('draws a running worker with a note on two lines, without the agent name', () => {
  const { text, label } = rowText({
    ...running,
    agent: 'claude',
    progressNote: 'Running typecheck'
  })
  expect(text).toBe('Review journalRunning typecheck')
  expect(label).toMatch(/· Claude · Working · Running typecheck \(earlier note\)$/)
})

it.each([
  ['needs-you', 'Waiting on you'],
  ['coordinator', 'Waiting on coordinator'],
  ['failed', 'Failed'],
  ['unexpected', 'Stopped unexpectedly'],
  ['idle', 'Idle'],
  ['unavailable', 'Status unavailable'],
  ['starting', 'Starting'],
  ['saving', 'Saving result…'],
  ['stopping', 'Stopping…']
] as const)('draws a %s worker with its state on line 2', (state, line) => {
  expect(rowText({ ...running, agent: 'claude', state, progressNote: 'Old note' }).text).toBe(
    `Review journal${line}`
  )
})

it('keeps the agent name and state in the spoken label', () => {
  expect(rowText({ ...running, agent: 'claude' }).label).toBe('Review journal · Claude · Working')
})
