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
