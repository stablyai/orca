// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_DOCK_FIT_ATTRIBUTE,
  NATIVE_CHAT_DOCK_SCROLLS_ATTRIBUTE,
  runNativeChatDockFit
} from './native-chat-dock-fit'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

// Natural item heights at each fit level, as the CSS for that level would lay them out.
const QUEUE = [124, 28, 28, 28, 28, 28]
const CARD = [272, 272, 272, 160, 160, 160]
const COMPOSER = [150, 150, 60, 60, 60, 60]
const FLOOR = [80, 80, 80, 80, 0, 0]
const LEVELS = [
  '',
  'queue',
  'queue composer',
  'queue composer card',
  'queue composer card transcript'
]

function dockOf(paneHeight: () => number): { root: HTMLElement; dock: HTMLElement } {
  document.body.innerHTML = `<div data-native-chat-root><div data-native-chat-dock>
    <div id="queue" data-native-chat-queue><div data-native-chat-dock-pinned id="queue-header"></div></div>
    <div id="card" data-native-chat-question-card data-native-chat-dock-clip><div data-native-chat-dock-pinned id="footer"></div></div>
    <div id="composer" data-composer-field><div data-native-chat-dock-pinned id="box"></div></div>
  </div></div>`
  const root = document.querySelector<HTMLElement>('[data-native-chat-root]')!
  const dock = document.querySelector<HTMLElement>('[data-native-chat-dock]')!
  const level = (): number => {
    const tokens = root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
    const index = LEVELS.indexOf(tokens)
    return index === -1 ? tokens.split(' ').length : index
  }
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fitting reads only `length`, which a one-rect array has.
    () => [new DOMRect()] as unknown as DOMRectList
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const at = level()
    const top = FLOOR[at]!
    // Items keep their natural height; the dock is what is left of the pane under the transcript floor.
    const queue = { top, bottom: top + QUEUE[at]! }
    const card = { top: queue.bottom, bottom: queue.bottom + CARD[at]! }
    const composer = { top: card.bottom, bottom: card.bottom + COMPOSER[at]! }
    const boxes: Record<string, { top: number; bottom: number }> = {
      queue,
      'queue-header': { top, bottom: top + 28 },
      card,
      footer: { top: card.bottom - 40, bottom: card.bottom },
      composer,
      box: composer
    }
    const box = this.hasAttribute('data-native-chat-dock')
      ? { top, bottom: paneHeight() }
      : (boxes[this.id] ?? { top: 0, bottom: 0 })
    return new DOMRect(0, box.top, 100, box.bottom - box.top)
  })
  return { root, dock }
}

it('steps up one fallback at a time and back down when the pane has room again', () => {
  let pane = 700
  const { root, dock } = dockOf(() => pane)
  expect(runNativeChatDockFit(root, dock)).toBe(0)
  expect(root.hasAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe(false)
  // Room for everything once the queue folds to its header.
  pane = 560
  expect(runNativeChatDockFit(root, dock)).toBe(1)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue')
  pane = 470
  expect(runNativeChatDockFit(root, dock)).toBe(2)
  // Card scrolls before giving up the transcript floor.
  pane = 340
  expect(runNativeChatDockFit(root, dock)).toBe(3)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue composer card')
  pane = 260
  expect(runNativeChatDockFit(root, dock)).toBe(4)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue composer card transcript')
  pane = 700
  expect(runNativeChatDockFit(root, dock)).toBe(0)
  expect(root.hasAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe(false)
})

it('ends at the scrolling dock without measuring it when even the pinned parts cannot fit', () => {
  let pane = 120
  const { root, dock } = dockOf(() => pane)
  expect(runNativeChatDockFit(root, dock)).toBe(5)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe(
    'queue composer card transcript dock'
  )
  expect(dock.hasAttribute(NATIVE_CHAT_DOCK_SCROLLS_ATTRIBUTE)).toBe(true)
  // Leaving level 5 clears the dock's own scrolls attribute synchronously before measuring lower levels.
  pane = 340
  expect(runNativeChatDockFit(root, dock)).toBe(3)
  expect(dock.hasAttribute(NATIVE_CHAT_DOCK_SCROLLS_ATTRIBUTE)).toBe(false)
})

it('waits while a card animates its height, leaving the level as it was', () => {
  const { root, dock } = dockOf(() => 560)
  expect(runNativeChatDockFit(root, dock)).toBe(1)
  dock.querySelector('#card')!.setAttribute('data-native-chat-dock-animating', '')
  expect(runNativeChatDockFit(root, dock)).toBeNull()
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue')
})

it('steps up when a floored scroller shows fewer lines than it must', () => {
  const { root, dock } = dockOf(() => 700)
  const request = document.createElement('div')
  request.setAttribute('data-native-chat-dock-floor-lines', '2')
  request.style.lineHeight = '20px'
  dock.querySelector('#card')!.append(request)
  const height = { client: 12 }
  vi.spyOn(request, 'scrollHeight', 'get').mockReturnValue(120)
  vi.spyOn(request, 'clientHeight', 'get').mockImplementation(() => height.client)
  // One line of a long request in view: not enough, so the dock keeps folding.
  expect(runNativeChatDockFit(root, dock)).toBe(5)
  height.client = 40
  expect(runNativeChatDockFit(root, dock)).toBe(0)
})

it('steps up when a list scroller cannot show its first item whole', () => {
  const { root, dock } = dockOf(() => 700)
  const options = document.createElement('div')
  options.setAttribute('data-native-chat-dock-floor-first-item', '')
  options.innerHTML = '<div data-native-chat-dock-content><div id="first"></div><div></div></div>'
  dock.querySelector('#card')!.append(options)
  const height = { client: 20 }
  vi.spyOn(options, 'scrollHeight', 'get').mockReturnValue(120)
  vi.spyOn(options, 'clientHeight', 'get').mockImplementation(() => height.client)
  // A 48px first tile at the list's top.
  vi.spyOn(options, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 20))
  vi.spyOn(options.querySelector<HTMLElement>('#first')!, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 100, 100, 48)
  )
  expect(runNativeChatDockFit(root, dock)).toBe(5)
  height.client = 48
  expect(runNativeChatDockFit(root, dock)).toBe(0)
})

it('skips root attribute writes when starting from a fitting current level and still lifts the cap from 0', async () => {
  let pane = 340
  const { root, dock } = dockOf(() => pane)
  expect(runNativeChatDockFit(root, dock)).toBe(3)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue composer card')

  let writes = 0
  const observer = new MutationObserver((records) => {
    writes += records.length
  })
  observer.observe(root, { attributes: true, attributeFilter: [NATIVE_CHAT_DOCK_FIT_ATTRIBUTE] })

  expect(runNativeChatDockFit(root, dock, 3)).toBe(3)
  await Promise.resolve()
  expect(writes).toBe(0)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue composer card')

  // Growing beyond level 3 climbs directly from 4 without rewriting levels 0..3.
  pane = 260
  expect(runNativeChatDockFit(root, dock, 3)).toBe(4)
  await Promise.resolve()
  expect(writes).toBe(1)
  expect(root.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe('queue composer card transcript')

  // Room returning with from=0 still lifts the cap.
  pane = 700
  expect(runNativeChatDockFit(root, dock, 0)).toBe(0)
  expect(root.hasAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)).toBe(false)
  observer.disconnect()
})
