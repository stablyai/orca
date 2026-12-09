// @vitest-environment happy-dom
// Perf contract (Issue #61346): releasing a mouse selection must not force multi-rect layout via
// range.getClientRects(), selectionchange while an offer is open must check range endpoints in O(1)
// without re-running readQuotable(), and toggling suspended must not re-register document listeners.

import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SelectionAddToChatPopover, type QuotableSelection } from './SelectionAddToChatPopover'

function TestHost({
  readQuotable,
  suspended = false
}: {
  readQuotable: (root: HTMLElement) => QuotableSelection | null
  suspended?: boolean
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  return (
    <div ref={rootRef}>
      <p data-testid="reply">First sentence. Second sentence.</p>
      <SelectionAddToChatPopover
        rootRef={rootRef}
        enabled
        suspended={suspended}
        readQuotable={readQuotable}
        onAdd={() => {}}
      />
    </div>
  )
}

function getReplyTextNode(): Text {
  const node = screen.getByTestId('reply').firstChild
  if (!(node instanceof Text)) {
    throw new Error('Expected reply paragraph to contain a Text node')
  }
  return node
}

function setTextSelection(textNode: Text, start: number, end: number): Range {
  const range = document.createRange()
  range.setStart(textNode, start)
  range.setEnd(textNode, end)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return range
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.getSelection()?.removeAllRanges()
  cleanup()
})

it('does not call range.getClientRects on mouse-release selection', () => {
  let activeRange: Range | null = null
  render(
    <TestHost
      readQuotable={() => {
        if (!activeRange) {
          return null
        }
        return { text: activeRange.toString(), range: activeRange }
      }}
    />
  )
  const textNode = getReplyTextNode()
  activeRange = setTextSelection(textNode, 0, 15)
  const getClientRectsSpy = vi.spyOn(activeRange, 'getClientRects')

  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
    fireEvent.mouseUp(window, { button: 0, detail: 1, clientX: 40, clientY: 20 })
    vi.runAllTimers()
  })

  expect(screen.getByRole('button', { name: 'Add to chat' })).not.toBeNull()
  expect(getClientRectsSpy).toHaveBeenCalledTimes(0)
})

it('checks selectionchange in O(1) without calling readQuotable while offered', () => {
  let readQuotableCalls = 0
  render(
    <TestHost
      readQuotable={() => {
        readQuotableCalls += 1
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
          return null
        }
        const range = selection.getRangeAt(0)
        return { text: range.toString(), range }
      }}
    />
  )
  const textNode = getReplyTextNode()
  setTextSelection(textNode, 0, 15)

  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
    fireEvent.mouseUp(window, { button: 0, detail: 1, clientX: 40, clientY: 20 })
    vi.runAllTimers()
  })

  expect(screen.getByRole('button', { name: 'Add to chat' })).not.toBeNull()
  expect(readQuotableCalls).toBe(1)

  // Unchanged range endpoints keep the offer open with 0 extra readQuotable calls.
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
    document.dispatchEvent(new Event('selectionchange'))
    document.dispatchEvent(new Event('selectionchange'))
  })
  expect(screen.getByRole('button', { name: 'Add to chat' })).not.toBeNull()
  expect(readQuotableCalls).toBe(1)

  // Changed endpoints dismiss the offer immediately with 0 extra readQuotable calls.
  act(() => {
    window.getSelection()!.getRangeAt(0).setEnd(textNode, 20)
    document.dispatchEvent(new Event('selectionchange'))
  })
  expect(screen.queryByRole('button', { name: 'Add to chat' })).toBeNull()
  expect(readQuotableCalls).toBe(1)
})

it('does not re-register document selectionchange listeners when suspended toggles', () => {
  const addSpy = vi.spyOn(document, 'addEventListener')
  const removeSpy = vi.spyOn(document, 'removeEventListener')
  const readQuotable = (): QuotableSelection | null => null

  const { rerender } = render(<TestHost readQuotable={readQuotable} suspended={false} />)
  const selectionAdds = (): number =>
    addSpy.mock.calls.filter(([type]) => type === 'selectionchange').length
  const selectionRemoves = (): number =>
    removeSpy.mock.calls.filter(([type]) => type === 'selectionchange').length

  expect(selectionAdds()).toBe(1)
  expect(selectionRemoves()).toBe(0)

  rerender(<TestHost readQuotable={readQuotable} suspended={true} />)
  rerender(<TestHost readQuotable={readQuotable} suspended={false} />)
  rerender(<TestHost readQuotable={readQuotable} suspended={true} />)
  rerender(<TestHost readQuotable={readQuotable} suspended={false} />)

  expect(selectionAdds()).toBe(1)
  expect(selectionRemoves()).toBe(0)
})
