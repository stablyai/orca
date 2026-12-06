// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkerDockRoster } from './WorkerDockRoster'
import type { WorkerDockRowView } from './WorkerDockRow'
import { WORKER_DOCK_CLOSE_DELAY, WORKER_DOCK_OPEN_DELAY } from './use-worker-dock-popover'
import { NativeChatWorkerDockFrame } from './NativeChatWorkerDockFrame'
import { NativeChatJumpToLatest } from '../../../viewport/scroll/NativeChatJumpToLatest'
import {
  NativeChatWorkerChipHost,
  NativeChatWorkerChipSlot,
  WorkerChipPortal
} from './worker-chip-slot'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const worker: WorkerDockRowView = {
  id: 'home/source/worker/a',
  dispatchId: 'attempt-a',
  source: 'source',
  kind: 'worker',
  name: 'Worker a',
  title: 'Review change a',
  model: null,
  state: 'running',
  changedAt: 100,
  startedAt: 0,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}

function Dock({
  onOpen,
  onJump,
  hosted,
  empty = false
}: {
  onOpen: (row: WorkerDockRowView) => void
  onJump?: () => void
  /** Drawn through the chip's host: in history's loading placeholder (no Jump to latest), or the
   *  message list once ready, which moves the chip to the list's slot. */
  hosted?: 'loading' | 'ready'
  /** No workers: the dock draws nothing. */
  empty?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const jump = <NativeChatJumpToLatest visible onJump={onJump ?? (() => {})} />
  const dock = (
    <NativeChatWorkerDockFrame overlay>
      <WorkerDockRoster
        identities={empty ? [] : [worker]}
        rows={new Map(empty ? [] : [[worker.id, worker]])}
        visible
        expanded={expanded}
        onExpandedChange={setExpanded}
        pending={new Set()}
        onOpen={onOpen}
        onAction={() => {}}
        onClearAll={() => {}}
      />
    </NativeChatWorkerDockFrame>
  )
  return (
    <TooltipProvider>
      <div data-native-chat-root="">
        {hosted ? (
          <NativeChatWorkerChipHost chip={<WorkerChipPortal>{dock}</WorkerChipPortal>}>
            {hosted === 'ready' ? (
              <div key="list">
                <div>{jump}</div>
                <NativeChatWorkerChipSlot />
              </div>
            ) : (
              <div key="placeholder">
                <NativeChatWorkerChipSlot />
              </div>
            )}
          </NativeChatWorkerChipHost>
        ) : (
          <div>
            <div>{jump}</div>
            {dock}
          </div>
        )}
      </div>
    </TooltipProvider>
  )
}

const pill = () => document.querySelector<HTMLElement>('[data-worker-dock-pill]')!
const panel = () => document.querySelector<HTMLElement>('[data-worker-dock-card]')
const row = () => document.querySelector<HTMLElement>('[data-worker-dock-open]')!
const mouse = { pointerType: 'mouse' }
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

function enter(target: HTMLElement) {
  fireEvent.pointerOver(target, { ...mouse, relatedTarget: document.body })
}
function leave(target: HTMLElement) {
  fireEvent.pointerOut(target, { ...mouse, relatedTarget: document.body })
}
function hoverOpen() {
  enter(pill())
  wait(WORKER_DOCK_OPEN_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
}

it('opens only after the pointer rests on the pill, not on a quick pass', () => {
  render(<Dock onOpen={() => {}} />)
  enter(pill())
  wait(WORKER_DOCK_OPEN_DELAY - 1)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
  leave(pill())
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
  hoverOpen()
})

it('stays open while the pointer crosses from the pill to the panel, then closes after a beat', () => {
  render(<Dock onOpen={() => {}} />)
  hoverOpen()
  const card = panel()!
  fireEvent.pointerOut(pill(), { ...mouse, relatedTarget: card })
  fireEvent.pointerOver(card, { ...mouse, relatedTarget: pill() })
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  leave(card)
  wait(WORKER_DOCK_CLOSE_DELAY - 1)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  wait(1)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('stays open while the pointer crosses onto Jump to latest above the panel, then closes after a beat off both', () => {
  const onJump = vi.fn()
  render(<Dock onOpen={() => {}} onJump={onJump} />)
  hoverOpen()
  const jump = document.querySelector<HTMLElement>('[data-native-chat-jump-latest]')!
  // Across the gap between the panel and the button.
  leave(panel()!)
  wait(WORKER_DOCK_CLOSE_DELAY / 2)
  fireEvent.pointerEnter(jump, mouse)
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(jump)
  expect(onJump).toHaveBeenCalledTimes(1)
  fireEvent.pointerLeave(jump, { ...mouse, relatedTarget: document.body })
  wait(WORKER_DOCK_CLOSE_DELAY - 1)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  wait(1)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a panel closed while the pointer is on Jump to latest does not count the pointer as still there', async () => {
  render(
    <>
      <textarea aria-label="Message" />
      <Dock onOpen={() => {}} />
    </>
  )
  hoverOpen()
  const jump = document.querySelector<HTMLElement>('[data-native-chat-jump-latest]')!
  leave(panel()!)
  fireEvent.pointerEnter(jump, mouse)
  // Escape closes it; the pointer then moves away, a leave the closed panel no longer hears.
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
  pill().focus()
  fireEvent.click(pill(), { detail: 0 })
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  await act(async () => screen.getByLabelText('Message').focus())
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('Jump to latest holds the open panel after the chip moves into the message list', () => {
  const { rerender } = render(<Dock onOpen={() => {}} hosted="loading" />)
  hoverOpen()
  // History turns ready while the panel is open: the chip moves to the list's slot, next to Jump.
  rerender(<Dock onOpen={() => {}} hosted="ready" />)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  const jump = document.querySelector<HTMLElement>('[data-native-chat-jump-latest]')!
  leave(panel()!)
  fireEvent.pointerEnter(jump, mouse)
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  fireEvent.pointerLeave(jump, { ...mouse, relatedTarget: document.body })
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a click toggles the panel, and one it opened stays when the pointer leaves', () => {
  render(<Dock onOpen={() => {}} />)
  fireEvent.click(pill(), { detail: 1 })
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  leave(pill())
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(pill(), { detail: 1 })
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a click on a hover-opened panel pins it, and a second click closes it', () => {
  render(<Dock onOpen={() => {}} />)
  hoverOpen()
  fireEvent.click(pill(), { detail: 1 })
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  leave(pill())
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  fireEvent.click(pill(), { detail: 1 })
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('Escape closes a pinned panel only while focus is in its own pane', async () => {
  render(
    <>
      <input aria-label="Settings field" />
      <div data-native-chat-root="">
        <textarea aria-label="Other message" />
      </div>
      <Dock onOpen={() => {}} />
    </>
  )
  hoverOpen()
  fireEvent.click(pill(), { detail: 1 })
  leave(pill())
  await act(async () => screen.getByLabelText('Other message').focus())
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  await act(async () => screen.getByLabelText('Settings field').focus())
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  const own = document.createElement('textarea')
  pill().closest('[data-native-chat-root]')!.append(own)
  await act(async () => own.focus())
  fireEvent.keyDown(own, { key: 'Escape' })
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a hover-opened panel closes when the pointer leaves, even with a row focused from the keyboard', () => {
  render(<Dock onOpen={() => {}} />)
  hoverOpen()
  pill().focus()
  fireEvent.keyDown(pill(), { key: 'ArrowUp' })
  expect(document.activeElement).toBe(row())
  leave(pill())
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a hover-opened panel closes when the pointer leaves after a row control took focus', () => {
  render(<Dock onOpen={() => {}} />)
  hoverOpen()
  const action = document.querySelector<HTMLElement>('[data-worker-dock-action]')!
  fireEvent.pointerOver(action, { ...mouse, relatedTarget: pill() })
  action.focus()
  leave(action)
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a hover-opened panel closes when the pointer leaves while a page dialog (a tour card) shows', () => {
  render(
    <>
      <section role="dialog" aria-label="Tour card" />
      <Dock onOpen={() => {}} />
    </>
  )
  hoverOpen()
  leave(pill())
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a panel opened from the keyboard stays while focus is in the dock and closes when it leaves', async () => {
  render(
    <>
      <textarea aria-label="Message" />
      <Dock onOpen={() => {}} />
    </>
  )
  pill().focus()
  fireEvent.click(pill(), { detail: 0 })
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  fireEvent.keyDown(pill(), { key: 'ArrowUp' })
  enter(pill())
  leave(pill())
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  // The dock reads where focus went after the blur settles (a microtask).
  await act(async () => screen.getByLabelText('Message').focus())
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('the first click on a row of a hover-opened panel opens that worker', () => {
  const onOpen = vi.fn()
  render(<Dock onOpen={onOpen} />)
  hoverOpen()
  fireEvent.pointerOver(row(), { ...mouse, relatedTarget: pill() })
  fireEvent.pointerDown(row(), { ...mouse, button: 0, clientX: 0, clientY: 0 })
  fireEvent.click(row(), { detail: 1, clientX: 0, clientY: 0 })
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(onOpen.mock.calls[0][0]).toMatchObject({ id: worker.id })
})

it('Escape closes the panel from a row and returns focus to the pill', () => {
  render(<Dock onOpen={() => {}} />)
  fireEvent.click(pill(), { detail: 1 })
  row().focus()
  fireEvent.keyDown(row(), { key: 'Escape' })
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
  expect(document.activeElement).toBe(pill())
})

it('Escape closes a hover-opened panel while focus stays in the message box', () => {
  render(
    <>
      <textarea aria-label="Message" />
      <Dock onOpen={() => {}} />
    </>
  )
  screen.getByLabelText('Message').focus()
  hoverOpen()
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Escape' })
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a hover-opened panel whose roster empties under the pointer does not come back open', () => {
  const { rerender } = render(<Dock onOpen={() => {}} />)
  hoverOpen()
  rerender(<Dock onOpen={() => {}} empty />)
  rerender(<Dock onOpen={() => {}} />)
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a pending hover open is dropped when the roster empties before it fires', () => {
  const { rerender } = render(<Dock onOpen={() => {}} />)
  enter(pill())
  rerender(<Dock onOpen={() => {}} empty />)
  rerender(<Dock onOpen={() => {}} />)
  wait(WORKER_DOCK_OPEN_DELAY * 2)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a page dialog (a tour card) does not hold a keyboard-opened panel once focus leaves', () => {
  render(
    <>
      <textarea aria-label="Message" />
      <section role="dialog" aria-label="Tour card" />
      <Dock onOpen={() => {}} />
    </>
  )
  pill().focus()
  fireEvent.click(pill(), { detail: 0 })
  fireEvent.keyDown(pill(), { key: 'ArrowUp' })
  act(() => screen.getByLabelText('Message').focus())
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('a dialog opened from the dock holds a keyboard-opened panel until focus leaves it', () => {
  const { container } = render(
    <>
      <textarea aria-label="Message" />
      <Dock onOpen={() => {}} />
    </>
  )
  pill().focus()
  fireEvent.click(pill(), { detail: 0 })
  fireEvent.keyDown(pill(), { key: 'ArrowUp' })
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  const inside = document.createElement('button')
  dialog.append(inside)
  container.append(dialog)
  act(() => inside.focus())
  wait(1000)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  dialog.remove()
  act(() => screen.getByLabelText('Message').focus())
  wait(WORKER_DOCK_CLOSE_DELAY)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})
