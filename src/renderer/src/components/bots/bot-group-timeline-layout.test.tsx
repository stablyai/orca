// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { BotGroupTimelinePost } from './BotGroupTimeline'
import {
  botGroupTimelinePrefix,
  botGroupTimelineRange,
  createBotGroupLayoutAnchor
} from './bot-group-timeline-layout'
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

afterEach(cleanup)

it('ignores a stale layout write after navigation and retains no anchor for a spacer-only viewport', () => {
  const owner = createBotGroupLayoutAnchor()
  const viewport = { top: 0, bottom: 560, scale: 1, scrollTop: 4200, maxScrollTop: 90000 }
  const anchor = owner.capture(viewport, [{ key: 'tail', top: -8, bottom: 212 }])
  let scrollTop = viewport.scrollTop
  const write = (offset: number) => {
    scrollTop = offset
  }

  owner.navigate()
  expect(owner.capture(viewport, [{ key: 'tail', top: 4200, bottom: 4420 }])).toBeUndefined()
  owner.restore(anchor, viewport, { key: 'tail', top: 4000, bottom: 4220 }, write)
  expect(scrollTop).toBe(4200)
})

it('gives hidden rows no extent and still draws the latest visible row when following', () => {
  const tail = ['quiet-1', 'quiet-2', 'quiet-3', 'quiet-4', 'quiet-5']
  const heights = new Map<string, number | null>([
    ['hidden-first', null],
    ['measured', 100],
    ['hidden-middle', null],
    ['visible-zero', 0]
  ])
  for (const key of tail) {
    heights.set(key, null)
  }
  const prefix = botGroupTimelinePrefix(
    ['hidden-first', 'measured', 'hidden-middle', 'unseen', 'visible-zero', ...tail],
    heights,
    12,
    70
  )

  expect(prefix).toEqual([0, 0, 112, 112, 194, 206, 206, 206, 206, 206, 206])
  expect(
    botGroupTimelineRange({
      prefix,
      height: 60,
      top: 0,
      following: true,
      complete: false,
      pins: []
    })
  ).toEqual({ start: 1, end: 10 })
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
