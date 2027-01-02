// @vitest-environment happy-dom

import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { SelectionAddToChatPopover } from './SelectionAddToChatPopover'

const SELECTED = 'Selected transcript text'

afterEach(() => {
  vi.useRealTimers()
  window.getSelection()?.removeAllRanges()
  useAppStore.setState({ settings: null })
  cleanup()
})

function setShowSelectionPopover(value: boolean): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the popover reads only this setting.
  useAppStore.setState({ settings: { nativeChatShowSelectionPopover: value } as never })
}

function Harness({
  enabled = true,
  onSelectionSettled
}: {
  enabled?: boolean
  onSelectionSettled?: (root: HTMLElement) => void
}): React.JSX.Element {
  const root = useRef<HTMLDivElement | null>(null)
  return (
    <TooltipProvider>
      <div ref={root}>
        <p>{SELECTED}</p>
        <SelectionAddToChatPopover
          rootRef={root}
          enabled={enabled}
          readQuotable={() => {
            const selection = window.getSelection()
            if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
              return null
            }
            return { text: selection.toString(), range: selection.getRangeAt(0) }
          }}
          onSelectionSettled={onSelectionSettled}
          onAdd={() => {}}
        />
      </div>
    </TooltipProvider>
  )
}

function selectRange(): void {
  const node = screen.getByText(SELECTED)
  const range = document.createRange()
  range.selectNodeContents(node)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function selectWithMouse(detail = 1): void {
  selectRange()
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
    fireEvent.mouseUp(window, { button: 0, detail, clientX: 10, clientY: 10 })
  })
}

function selectWithKeyboard(): void {
  selectRange()
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
    fireEvent.keyUp(document, { key: 'Shift' })
  })
}

it('offers the button for a mouse selection by default', async () => {
  render(<Harness />)
  selectWithMouse()
  expect(await screen.findByRole('button', { name: 'Add to chat' })).toBeTruthy()
})

it('hides the offer for mouse selections when off but still settles the selection', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setShowSelectionPopover(false)
  const settled = vi.fn()
  render(<Harness onSelectionSettled={settled} />)
  selectWithMouse()
  act(() => vi.runAllTimers())
  expect(settled).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Add to chat' })).toBeNull()
})

it('hides the offer for keyboard selections when off but still settles the selection', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setShowSelectionPopover(false)
  const settled = vi.fn()
  render(<Harness onSelectionSettled={settled} />)
  selectWithKeyboard()
  act(() => vi.runAllTimers())
  expect(settled).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Add to chat' })).toBeNull()
})

it('cancels a pending offer when the preference turns off', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  render(<Harness />)
  // A double-click waits for the settle delay before offering.
  selectWithMouse(2)
  act(() => vi.advanceTimersByTime(100))
  expect(screen.queryByRole('button', { name: 'Add to chat' })).toBeNull()
  act(() => setShowSelectionPopover(false))
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.queryByRole('button', { name: 'Add to chat' })).toBeNull()
  act(() => setShowSelectionPopover(true))
  selectWithMouse()
  act(() => vi.runAllTimers())
  expect(screen.queryByRole('button', { name: 'Add to chat' })).not.toBeNull()
})

it('offers nothing and does not settle selections in an inactive pane', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const settled = vi.fn()
  render(<Harness enabled={false} onSelectionSettled={settled} />)
  selectWithMouse()
  act(() => vi.runAllTimers())
  expect(settled).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Add to chat' })).toBeNull()
})
