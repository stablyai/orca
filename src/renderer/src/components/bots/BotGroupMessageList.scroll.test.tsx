// @vitest-environment happy-dom
import { act, createRef, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroupRoomRow } from '../../../../shared/bots/bot-group-room-order'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { BotGroupMessageList } from './BotGroupMessageList'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

vi.mock('./BotGroupTurn', () => ({ BotGroupTurn: () => null }))
vi.mock('../native-chat/messages/rows/NativeChatMessageRow', () => ({
  MessageRow: ({ message }: { message: { id: string } }) => (
    <p data-native-chat-message-id={message.id} />
  )
}))
vi.mock('./BotGroupPeerRequestLine', () => ({ BotGroupPeerRequestLine: () => null }))

const VIEW = 400
/** What the list assumes for a line without answers. */
const ROW = 120
let heights: Record<string, number>
let show: (rows: BotGroupRoomRow[]) => void
let scroller: HTMLDivElement
let root: ReturnType<typeof createRoot>
const observers = new Set<Sizes>()

const rowId = (row: Element) => shown[Number(row.getAttribute('data-index'))]!.id
const heightOf = (row: Element) => heights[rowId(row)] ?? ROW
let shown: BotGroupRoomRow[]
const reveal = createRef<(messageId: string) => boolean>()
const toTop = vi.fn((row: HTMLElement) => row.dataset.nativeChatMessageId)

/** Reports each row's height from the table above, as a browser's layout would. */
class Sizes {
  rows = new Set<Element>()
  constructor(private readonly report: ResizeObserverCallback) {
    observers.add(this)
  }
  observe(row: Element) {
    this.rows.add(row)
    queueMicrotask(() => this.send(row))
  }
  unobserve(row: Element) {
    this.rows.delete(row)
  }
  disconnect() {
    observers.delete(this)
  }
  send(row: Element) {
    const blockSize = row.hasAttribute('data-index') ? heightOf(row) : VIEW
    const entry = { target: row, borderBoxSize: [{ blockSize, inlineSize: 600 }] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only these fields.
    this.report([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
  }
}

const line = (id: string, sequence: number, bot = false): BotGroupRoomRow => ({
  id,
  sequence,
  groupId: 'room',
  createdAt: 1,
  author: bot ? { kind: 'bot', id: 'juno', name: 'Juno' } : { kind: 'owner' },
  text: id,
  turns: []
})

const settle = () =>
  act(async () => {
    for (let turns = 0; turns < 20; turns += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  })
const resize = async () => {
  await act(async () => observers.forEach((seen) => seen.rows.forEach((row) => seen.send(row))))
  await settle()
}
const scrollTo = async (top: number) => {
  await act(async () => {
    scroller.scrollTop = top
    scroller.dispatchEvent(new Event('scroll'))
  })
  await settle()
}

/** Where a drawn row stands in the view. */
function topOf(id: string): number {
  let top = -scroller.scrollTop
  for (const child of scroller.querySelector('[data-bot-group-window]')!.children) {
    if (child.hasAttribute('data-index') && rowId(child) === id) {
      return top
    }
    if (child.hasAttribute('data-index')) {
      top += heightOf(child)
    } else if (child instanceof HTMLElement) {
      top += Number.parseFloat(child.style.height)
    }
  }
  throw new Error(`${id} is not drawn`)
}

function Room({ first }: { first: BotGroupRoomRow[] }) {
  const [rows, setRows] = useState(first)
  const [scrollRef] = useState(createRef<HTMLDivElement>)
  const [marks] = useState(createProgrammaticScrollMarks)
  const [roomRows] = useState(() => new BotGroupTranscriptRows())
  useLayoutEffect(() => {
    show = (next) => {
      shown = next
      setRows(next)
    }
    scroller = scrollRef.current!
  }, [scrollRef])
  return (
    <div ref={scrollRef}>
      <BotGroupMessageList
        messages={rows}
        hostId="local"
        groupId="room"
        threadId={undefined}
        tabId="tab"
        isVisible
        findActive={false}
        scrollRef={scrollRef}
        programmaticScrollMarks={marks}
        isFollowingEnd={() => false}
        readerAtEnd={() => false}
        leaveEnd={() => {}}
        ownerRows={
          new Map(
            rows.map(({ id }) => [
              id,
              { id, role: 'user', blocks: [], timestamp: 1, source: 'transcript' }
            ])
          )
        }
        roomContext={null}
        fileContexts={new Map()}
        roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: scrollRef }}
        roomRows={roomRows}
        sessions={new Map()}
        onStop={() => {}}
        onReply={() => {}}
        revealRef={reveal}
        scrollMessageToTop={toTop}
        unaskedOwnerIds={new Set()}
      />
    </div>
  )
}

beforeEach(() => {
  heights = {}
  vi.stubGlobal('ResizeObserver', Sizes)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.hasAttribute('data-index') ? heightOf(this) : VIEW
  })
  // A browser says so a frame after a write.
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (
    this: HTMLElement,
    to?: number | ScrollToOptions
  ) {
    this.scrollTop = typeof to === 'object' ? (to.top ?? 0) : 0
    requestAnimationFrame(() => this.dispatchEvent(new Event('scroll')))
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEW)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(100_000)
})
afterEach(async () => {
  await act(async () => root.unmount())
  observers.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

async function open(rows: BotGroupRoomRow[]) {
  shown = rows
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<Room first={rows} />))
  await settle()
}

const room = Array.from({ length: 30 }, (_, index) => line(`m${index + 1}`, index + 1))

it('keeps what is read in place when the line above it is posted again at the end', async () => {
  heights = { m10: 300 }
  const rows = room.with(9, line('m10', 10, true))
  await open(rows)
  await scrollTo(1_200)
  expect(topOf('m11')).toBe(180)
  await act(async () => show([...rows.toSpliced(9, 1), line('m10', 31, true)]))
  await resize()
  expect(scroller.scrollTop).toBe(1_200)
})

it('keeps what is read in place when an answer above it moves away while scrolling up', async () => {
  heights = { m10: 700 }
  await open(room)
  await scrollTo(1_000)
  await scrollTo(1_950)
  await act(async () => {
    scroller.scrollTop = 1_920
    scroller.dispatchEvent(new Event('scroll'))
  })
  expect(topOf('m10')).toBe(-840)
  expect(topOf('m13')).toBe(100)
  heights = { m10: 120 }
  await resize()
  expect(topOf('m13')).toBe(100)
})

it('goes to a far question, and gives way when the reader scrolls first', async () => {
  toTop.mockClear()
  await open(room)
  await act(async () => {
    reveal.current!('m28')
    await new Promise((resolve) => requestAnimationFrame(resolve))
    scroller.scrollTop = 240
    scroller.dispatchEvent(new Event('scroll'))
  })
  for (let turns = 0; turns < 5; turns += 1) {
    await act(async () => void (await new Promise((resolve) => requestAnimationFrame(resolve))))
  }
  expect(toTop).not.toHaveBeenCalled()
  expect(scroller.scrollTop).toBe(240)
  reveal.current!('m28')
  await act(async () => vi.waitFor(() => expect(toTop).toHaveBeenCalledOnce(), 3_000))
  expect(toTop.mock.results[0]!.value).toBe('m28')
})
