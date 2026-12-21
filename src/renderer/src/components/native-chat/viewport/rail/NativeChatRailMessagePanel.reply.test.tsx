// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeChatRailMessagePanel } from './NativeChatRailMessagePanel'
import type { NativeChatRailItem } from './native-chat-message-rail-items'

const items: NativeChatRailItem[] = [
  { id: 'm1', slotIndex: 0, text: 'Status?', hasImages: false, timestamp: 1 },
  { id: 'm2', slotIndex: 1, text: 'Ship it', hasImages: false, timestamp: 2 },
  { id: 'm3', slotIndex: 2, text: 'Thanks', hasImages: false, timestamp: 3 }
]
const positions = new Map(items.map((item, index) => [item.id, index]))
const replies: Record<string, string> = { m1: 'All green', m2: '' }

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(28)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 28))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function panel(replyPreview?: (id: string) => string) {
  return render(
    <NativeChatRailMessagePanel
      panelRef={createRef<HTMLDivElement>()}
      panelId="panel"
      items={items}
      positions={positions}
      activeId="m3"
      mode="hover"
      focusRequest={0}
      onPick={() => undefined}
      onEscape={() => undefined}
      onPromote={() => undefined}
      onFocusLeave={() => undefined}
      onPointerEnter={() => undefined}
      onPointerLeave={() => undefined}
      replyPreview={replyPreview}
    />
  )
}

const reply = (container: HTMLElement): string | null =>
  container.querySelector('[data-native-chat-rail-list-reply]')?.textContent ?? null

it("shows the replies to the list row under the pointer, and keeps the list's search", () => {
  const { container } = panel((id) => replies[id] ?? '')
  expect(container.querySelector('input')).not.toBeNull()
  const target =
    container.querySelector('#panel-opt-m1') ??
    Array.from(container.querySelectorAll('div')).find(
      (element) =>
        element.textContent?.includes('Status?') && element.className.includes('jump-palette-item')
    )
  expect(target).toBeTruthy()
  fireEvent.pointerMove(target!)
  expect(reply(container)).toBe('All green')
  // Searching still filters the list.
  fireEvent.change(container.querySelector('input')!, { target: { value: 'thanks' } })
  expect(container.textContent).toContain('Thanks')
  expect(container.textContent).not.toContain('Ship it')
})

it('shows no reply line for lists that do not supply replies', () => {
  const { container } = panel()
  const target = Array.from(container.querySelectorAll('div')).find((element) =>
    element.className.includes('jump-palette-item')
  )
  fireEvent.pointerMove(target!)
  expect(reply(container)).toBeNull()
})

const rowFor = (container: HTMLElement, text: string): HTMLElement | undefined =>
  Array.from(container.querySelectorAll<HTMLElement>('div')).find(
    (element) =>
      element.textContent?.includes(text) && element.className.includes('jump-palette-item')
  )

it('lets keyboard navigation take the reply preview back from the row under the pointer', () => {
  const { container } = panel((id) => replies[id] ?? '')
  fireEvent.pointerMove(rowFor(container, 'Status?')!)
  expect(reply(container)).toBe('All green')
  // The highlight starts on the active row (m3); ArrowUp moves it to m2, which has no reply.
  fireEvent.keyDown(container.querySelector('input')!, { key: 'ArrowUp' })
  expect(reply(container)).toBeNull()
  fireEvent.keyDown(container.querySelector('input')!, { key: 'ArrowUp' })
  expect(reply(container)).toBe('All green')
})

it('falls back to the highlighted row when filtering removes the hovered row', () => {
  const { container } = panel((id) => replies[id] ?? '')
  fireEvent.pointerMove(rowFor(container, 'Ship it')!)
  fireEvent.keyDown(container.querySelector('input')!, { key: 'ArrowUp' })
  fireEvent.keyDown(container.querySelector('input')!, { key: 'ArrowUp' })
  // Pointer back on m2, then filter to m1 only: the highlight is m1, whose reply shows.
  fireEvent.pointerMove(rowFor(container, 'Ship it')!)
  fireEvent.change(container.querySelector('input')!, { target: { value: 'status' } })
  expect(reply(container)).toBe('All green')
})
