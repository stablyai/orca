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
  action: (row: WorkerDockRowView, kind: 'stop' | 'clear') => void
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
  return { label: open.getAttribute('aria-label') }
}

const QUESTION = 'Use the sample data?'
// Line 2 plain, with a note, with a question, with both; blank ones count as none.
const EXTRAS = [
  {},
  { progressNote: 'A note' },
  { question: QUESTION },
  { progressNote: 'A note', question: QUESTION },
  { progressNote: '  ', question: '  ' }
]
const always = (line: string) => EXTRAS.map(() => line)
it.each<
  [state: WorkerDockRowView['state'], spoken: string, lines: string[], linesWithModel: string[]]
>([
  [
    'running',
    'Working',
    ['', 'A note', '', 'A note', ''],
    ['|Opus 5.6', 'A note|Opus 5.6', '|Opus 5.6', 'A note|Opus 5.6', '|Opus 5.6']
  ],
  ['idle', 'Idle', always(''), always('')],
  ['failed', 'Failed', always(''), always('')],
  ['starting', 'Starting', always(''), always('')],
  ['saving', 'Saving result…', always(''), always('')],
  [
    'needs-you',
    'Waiting on you',
    ['Waiting on you', 'Waiting on you', '', '', 'Waiting on you'],
    ['Waiting on you|Opus 5.6', 'Waiting on you|Opus 5.6', '', '', 'Waiting on you|Opus 5.6']
  ],
  [
    'unexpected',
    'Stopped unexpectedly',
    always('Stopped unexpectedly'),
    always('Stopped unexpectedly|Opus 5.6')
  ],
  ['stopping', 'Stopping…', always('Stopping…'), always('Stopping…|Opus 5.6')],
  [
    'waiting',
    'Waiting on coordinator',
    always('Waiting on coordinator'),
    always('Waiting on coordinator|Opus 5.6')
  ],
  [
    'coordinator',
    'Waiting on coordinator',
    always('Waiting on coordinator'),
    always('Waiting on coordinator|Opus 5.6')
  ],
  [
    'unavailable',
    'Status unavailable',
    always('Status unavailable'),
    always('Status unavailable|Opus 5.6')
  ]
])(
  'draws line 2 of a %s worker only when it adds to the mark and title, and always speaks the state and model',
  (state, spoken, lines, linesWithModel) => {
    const draw = (model: string | null) =>
      EXTRAS.map((extra) => {
        const { label } = rowText({ ...running, agent: 'claude', model, state, ...extra })
        const line = document.querySelector('[data-worker-dock-detail]')?.textContent ?? ''
        cleanup()
        expect(label).toContain(` · Claude · ${spoken}`)
        expect(label?.endsWith(' · Opus 5.6')).toBe(model !== null)
        return model ? line.replace(/(?=Opus 5\.6$)/, '|') : line
      })
    expect(draw(null)).toEqual(lines)
    expect(draw('claude-opus-5-6')).toEqual(linesWithModel)
  }
)

it('keeps the agent name and state in the spoken label', () => {
  expect(rowText({ ...running, agent: 'claude' }).label).toBe('Review journal · Claude · Working')
})
