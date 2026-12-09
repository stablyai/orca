// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useCallback, useLayoutEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BotGroupTimelinePost,
  MeasuredBotGroupTimeline,
  renderBotGroupTimeline
} from './BotGroupTimeline'
import { useBotTranscriptFollow } from './use-bot-transcript-follow'
import { createBotGroupLayoutAnchor } from './bot-group-timeline-layout'
import { createBotGroupTimelineElements } from './bot-group-timeline-elements'
import {
  blocksBotGroupWindow,
  canWindowBotGroupTimeline,
  isBotGroupWindowHarnessScope
} from './bot-group-window-eligibility'
import type { BotGroupRoomRow } from '../../../../shared/bots/bot-group-room-order'

const DEFAULT_VIEW = {
  loadedPosts: 450,
  visible: true,
  focusedGroup: true,
  unread: false,
  working: false,
  finding: false,
  blockedSession: false
}
const SETTLED_SESSION = {
  status: 'ready',
  readable: true,
  isWorking: false,
  sendOut: false,
  stopPressed: false,
  prompts: []
}
const HEIGHT = 560
const GAP = 40
const POSTS = Array.from({ length: 450 }, (_, index) => ({ id: `post-${index}`, height: 220 }))
const rowHeight = (node: Element) =>
  node instanceof HTMLElement
    ? Number.parseFloat(
        node.style.height || node.firstElementChild?.getAttribute('data-height') || '0'
      )
    : 0

function columnExtent(column: Element | null) {
  if (!column) {
    return 0
  }
  return Array.from(column.children).reduce(
    (sum, child, index) => sum + rowHeight(child) + (index ? GAP : 0),
    48
  )
}

function Fixture({
  posts = POSTS,
  complete = false,
  measured = true,
  working = false,
  approval = false,
  finding = false,
  rowRendered,
  expose
}: {
  posts?: typeof POSTS
  complete?: boolean
  measured?: boolean
  working?: boolean
  approval?: boolean
  finding?: boolean
  rowRendered?: () => void
  expose: (state: ReturnType<typeof useBotTranscriptFollow>) => void
}) {
  const follow = useBotTranscriptFollow({
    itemCount: posts.length,
    measuredRoom: measured,
    isVisible: true,
    isWorking: working
  })
  useLayoutEffect(() => expose(follow), [follow, expose])
  const connect = useCallback(
    (node: HTMLDivElement | null) => {
      follow.scrollRef.current = node
      if (!node) {
        return
      }
      let offset = 0
      const extent = () => columnExtent(node.firstElementChild)
      Object.defineProperties(node, {
        clientHeight: { configurable: true, value: HEIGHT },
        offsetHeight: { configurable: true, value: HEIGHT },
        scrollHeight: { configurable: true, get: extent },
        scrollTop: {
          configurable: true,
          get: () => Math.min(offset, Math.max(0, extent() - HEIGHT)),
          set: (requested: number) => {
            offset = Math.max(0, Math.min(requested, extent() - HEIGHT))
          }
        }
      })
    },
    [follow.scrollRef]
  )
  const renderPost = (post: (typeof POSTS)[number]) => {
    rowRendered?.()
    return <div data-height={post.height}>{post.id}</div>
  }
  return (
    <div ref={connect} data-test-scroll {...follow.scrollerProps}>
      <div ref={follow.contentRef}>
        {measured ? (
          <MeasuredBotGroupTimeline
            posts={posts}
            viewport={follow.roomViewport}
            renderPost={renderPost}
            complete={
              complete ||
              !canWindowBotGroupTimeline(
                {
                  ...DEFAULT_VIEW,
                  loadedPosts: posts.length,
                  working,
                  finding,
                  blockedSession: blocksBotGroupWindow(
                    approval
                      ? { ...SETTLED_SESSION, prompts: ['fixture-approval'] }
                      : SETTLED_SESSION
                  )
                },
                []
              )
            }
          />
        ) : (
          renderBotGroupTimeline(posts, renderPost)
        )}
      </div>
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('draws the real newest post and pins cold/append to bottom, then preserves a detached reading row through a complete lease and prepend', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.hasAttribute('data-test-scroll')) {
      return new DOMRect(0, 0, 900, HEIGHT)
    }
    const scroller = this.closest<HTMLElement>('[data-test-scroll]')
    const parent = this.parentElement
    if (!scroller || !parent || parent !== scroller.firstElementChild) {
      return new DOMRect()
    }
    let top = 24 - scroller.scrollTop
    for (const sibling of parent.children) {
      if (sibling === this) {
        return new DOMRect(0, top, 900, rowHeight(this))
      }
      top += rowHeight(sibling) + GAP
    }
    return new DOMRect()
  })
  let follow: ReturnType<typeof useBotTranscriptFollow> | undefined
  const expose = (next: NonNullable<typeof follow>) => {
    follow = next
  }
  const rowRendered = vi.fn()
  const app = render(<Fixture expose={expose} rowRendered={rowRendered} />)
  const s = app.container.querySelector<HTMLElement>('[data-test-scroll]')!
  const post = (key: string) =>
    Array.from(s.querySelectorAll('[data-height]')).find((entry) => entry.textContent === key)
      ?.parentElement ?? null
  const drawn = () => s.querySelectorAll('[data-height]').length
  const gap = () => s.scrollHeight - s.clientHeight - s.scrollTop
  expect(post('post-449')?.outerHTML).toBe(
    '<div class="space-y-5 empty:hidden"><div data-height="220">post-449</div></div>'
  )
  expect(drawn()).toBeLessThan(10)
  expect(gap()).toBeLessThanOrEqual(1)

  const appended = [...POSTS, { id: 'post-450', height: 280 }]
  app.rerender(<Fixture expose={expose} posts={appended} rowRendered={rowRendered} />)
  expect(post('post-450')?.textContent).toBe('post-450')
  expect(gap()).toBeLessThanOrEqual(1)

  act(() => {
    follow!.leaveEnd()
    s.scrollTop = 24 + 22 * (220 + GAP) + 8
    s.dispatchEvent(new Event('scroll'))
  })
  expect(follow!.roomViewport.isFollowingEnd()).toBe(false)
  expect(post('post-22')?.getBoundingClientRect().top).toBe(-8)
  expect(post('post-2')).toBeNull()
  const beforeNudge = rowRendered.mock.calls.length
  act(() => {
    s.scrollTop += 2
    s.dispatchEvent(new Event('scroll'))
    s.scrollTop -= 2
    s.dispatchEvent(new Event('scroll'))
  })
  expect(rowRendered.mock.calls).toHaveLength(beforeNudge)
  const reading = post('post-22')
  for (const state of [{ working: true }, { approval: true }, { finding: true }]) {
    app.rerender(<Fixture expose={expose} posts={appended} {...state} />)
    expect(drawn()).toBe(451)
    expect(post('post-2')?.textContent).toBe('post-2')
    expect(post('post-22')).toBe(reading)
    expect(reading?.getBoundingClientRect().top).toBe(-8)
  }
  app.rerender(<Fixture expose={expose} posts={appended} />)
  expect(drawn()).toBeLessThan(10)
  expect(post('post-22')?.getBoundingClientRect().top).toBe(-8)

  const prepended = [{ id: 'old', height: 220 }, ...appended]
  app.rerender(<Fixture expose={expose} posts={prepended} />)
  expect(post('post-22')?.getBoundingClientRect().top).toBe(-8)
  expect(follow!.roomViewport.isFollowingEnd()).toBe(false)

  app.rerender(<Fixture expose={expose} posts={prepended} finding />)
  const target = post('post-34')!
  act(() => follow!.scrollMessageToTop(target))
  expect(target.getBoundingClientRect().top).toBe(0)
  app.rerender(<Fixture expose={expose} posts={prepended} />)
  expect(post('post-34')).toBe(target)
  expect(target.getBoundingClientRect().top).toBe(0)
  expect(drawn()).toBeLessThan(10)
  act(() => follow!.jumpToLatest())
  expect(post('post-450')?.textContent).toBe('post-450')
  expect(gap()).toBeLessThanOrEqual(1)
})

it('ignores a stale layout write after navigation and retains no anchor for a spacer-only viewport', () => {
  const owner = createBotGroupLayoutAnchor()
  const viewport = { top: 0, bottom: 560, scale: 1, scrollTop: 4200, maxScrollTop: 90000 }
  const anchor = owner.capture(viewport, [{ key: 'tail', top: -8, bottom: 212 }])
  owner.navigate()
  expect(owner.capture(viewport, [{ key: 'tail', top: 4200, bottom: 4420 }])).toBeUndefined()
  const write = vi.fn()
  owner.restore(anchor, viewport, { key: 'tail', top: 4000, bottom: 4220 }, write)
  expect(write).not.toHaveBeenCalled()
})

it('default and full opt-in compatibility draw identical post markup without measurement metadata', () => {
  const expose = () => undefined
  const control = render(<Fixture measured={false} expose={expose} />)
  const compatible = render(<Fixture complete expose={expose} />)
  const column = (root: HTMLElement) => root.querySelector('[data-test-scroll]')?.firstElementChild
  expect(column(control.container)?.childElementCount).toBe(450)
  expect(column(control.container)?.lastElementChild?.textContent).toBe('post-449')
  expect(column(compatible.container)?.innerHTML).toBe(column(control.container)?.innerHTML)
})

it('ref-owned entries stay scoped to a room and follow actual DOM reorder and removal', () => {
  const a = createBotGroupTimelineElements()
  const b = createBotGroupTimelineElements()
  const rows = (elements: typeof a, keys: string[]) => (
    <section>
      {keys.map((key) => (
        <BotGroupTimelinePost key={key} measurement={{ key, elements }}>
          <span>{key}</span>
        </BotGroupTimelinePost>
      ))}
    </section>
  )
  const first = render(rows(a, ['old', 'same']))
  const second = render(rows(b, ['same']))
  const sharedA = a.element('same')
  const sharedB = b.element('same')
  const firstColumn = first.container.querySelector('section')!
  expect(sharedA).toBe(firstColumn.lastElementChild)
  expect(sharedB).toBe(second.container.querySelector('section')?.firstElementChild)
  expect(a.key(sharedA?.firstChild?.firstChild ?? null)).toBe('same')
  expect(b.key(sharedA ?? null)).toBeUndefined()
  expect(a.key(sharedB ?? null)).toBeUndefined()
  first.rerender(rows(a, ['same', 'old']))
  expect(a.in(firstColumn).map((row) => row.key)).toEqual(['same', 'old'])
  expect(a.element('same')).toBe(sharedA)
  first.rerender(rows(a, ['old']))
  expect(a.key(sharedA ?? null)).toBeUndefined()
  expect(a.element('same')).toBeUndefined()
  expect(b.element('same')).toBe(sharedB)
})

it('stale ref cleanup cannot delete a replacement registered for the same logical post', () => {
  const elements = createBotGroupTimelineElements()
  const before = document.createElement('div')
  const after = document.createElement('div')
  const cleanupOld = elements.attach('same', before)
  const cleanupNew = elements.attach('same', after)
  expect(elements.key(before)).toBeUndefined()
  cleanupOld()
  expect(elements.element('same')).toBe(after)
  expect(elements.key(after)).toBe('same')
  cleanupNew()
  expect(elements.element('same')).toBeUndefined()
})

it('admits only opted-in visible focused local long settled history and falls back for unsafe session states', () => {
  const supported = {
    optedIn: true,
    webClient: false,
    hostId: 'local',
    threaded: false,
    hasRemoteMembers: false
  }
  expect(isBotGroupWindowHarnessScope(supported)).toBe(true)
  for (const excluded of [
    { optedIn: false },
    { webClient: true },
    { hostId: undefined },
    { hostId: 'ssh:fixture' },
    { threaded: true },
    { hasRemoteMembers: true }
  ]) {
    expect(isBotGroupWindowHarnessScope({ ...supported, ...excluded })).toBe(false)
  }

  const loaded: BotGroupRoomRow = {
    id: 'post-1',
    groupId: 'room',
    sequence: 1,
    author: { kind: 'owner' },
    createdAt: 0,
    text: 'Synthetic',
    turns: [
      {
        operationId: 'op',
        botId: 'bot',
        botName: 'Bot',
        avatar: null,
        agent: 'claude',
        sessionId: 'session',
        reply: null
      }
    ]
  }
  expect(canWindowBotGroupTimeline(DEFAULT_VIEW, [loaded])).toBe(true)
  expect(canWindowBotGroupTimeline({ ...DEFAULT_VIEW, loadedPosts: 255 }, [loaded])).toBe(false)
  expect(canWindowBotGroupTimeline({ ...DEFAULT_VIEW, loadedPosts: 256 }, [loaded])).toBe(true)
  for (const excluded of [
    { visible: false },
    { focusedGroup: false },
    { unread: true },
    { finding: true },
    { working: true },
    { blockedSession: true }
  ]) {
    expect(canWindowBotGroupTimeline({ ...DEFAULT_VIEW, ...excluded }, [loaded])).toBe(false)
  }
  expect(
    canWindowBotGroupTimeline(DEFAULT_VIEW, [
      { ...loaded, turns: [{ ...loaded.turns[0]!, reply: undefined }] }
    ])
  ).toBe(false)
  expect(blocksBotGroupWindow(undefined)).toBe(true)
  expect(blocksBotGroupWindow(SETTLED_SESSION)).toBe(false)
  for (const excluded of [
    { status: 'loading' },
    { readable: false },
    { isWorking: true },
    { sendOut: true },
    { stopPressed: true },
    { prompts: ['fixture-approval'] }
  ]) {
    expect(blocksBotGroupWindow({ ...SETTLED_SESSION, ...excluded })).toBe(true)
  }
})
