// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import {
  useNativeChatFindMatches,
  type NativeChatFindMatches
} from './use-native-chat-find-matches'
import { useNativeChatHostFind } from './use-native-chat-host-find'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import {
  countNativeChatFindMatches,
  countNativeChatFindText,
  nativeChatFindSegments,
  foldNativeChatFindQuery
} from '../../../../../../shared/native-chat/find/native-chat-find-text'
import { splitStableMarkdownBlocks } from '../../../../../../shared/native-chat/find/native-chat-find-markdown-chunks'
import { NativeChatFindInputParams } from '../../../../../../shared/rpc-contract/native-chat/native-chat-params'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1', conversation: 'claude:s1' }

type FindOptions = Pick<
  Parameters<typeof useNativeChatFindMatches>[0],
  'target' | 'extraTarget' | 'hostTotalMatches'
>

function Transcript({
  restoredQuery,
  report,
  children,
  options,
  query
}: {
  restoredQuery: string | null
  report: (find: NativeChatFindMatches) => void
  children: ReactNode
  options?: FindOptions
  query: string
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const find = useNativeChatFindMatches({
    rootRef,
    barRef,
    query,
    isVisible: true,
    revealMatch: () => {},
    restoredQuery,
    ...options
  })
  useLayoutEffect(() => {
    report(find)
  })
  return (
    <div ref={rootRef}>
      <div data-native-chat-transcript-column="">{children}</div>
    </div>
  )
}

function mount(restoredQuery: string | null, query = 'cat') {
  let latest: NativeChatFindMatches | null = null
  const at = (children: ReactNode, options?: FindOptions) => (
    <NativeChatViewTabContext value={TAB}>
      <Transcript
        restoredQuery={restoredQuery}
        query={query}
        options={options}
        report={(find) => (latest = find)}
      >
        {children}
      </Transcript>
    </NativeChatViewTabContext>
  )
  return (children: ReactNode, options?: FindOptions) => {
    const view = render(at(children, options))
    return {
      find: () => latest!,
      draw: (next: ReactNode, opts?: FindOptions) => view.rerender(at(next, opts)),
      unmount: view.unmount
    }
  }
}
const rows = (...ids: string[]) =>
  ids.map((id) => (
    <div key={id} data-native-chat-row-key={id}>
      cat cat
    </div>
  ))

beforeEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [TAB.worktreeId]: [
        {
          id: TAB.tabId,
          entityId: TAB.tabId,
          groupId: 'group',
          worktreeId: TAB.worktreeId,
          contentType: 'terminal',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('a chat switched back to keeps the match Find had selected', () => {
  const first = mount(null)(rows('m1', 'm2'))
  expect(first.find().matchCount).toBe(4)
  act(() => first.find().step(1))
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(2)
  first.unmount()
  const back = mount('cat')(rows('m1', 'm2'))
  expect(back.find().activeIndex).toBe(2)
})

it("a chat whose kept match's row draws after the first search still lands on that match", async () => {
  const first = mount(null)(rows('m1', 'm2'))
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(1)
  first.unmount()
  // Back with only the newest row drawn, as a remount starts at the end.
  const back = mount('cat')(rows('m2'))
  expect(back.find().activeIndex).toBe(0)
  await act(async () => {
    back.draw(rows('m1', 'm2'))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  expect(back.find().activeIndex).toBe(1)
})

it('merges expanded tool/reasoning/streaming matches, skips code headers, aligns KaTeX, and preserves DOM fallback', () => {
  const mixed = (
    <>
      <div data-native-chat-find-entry="m1">
        <div data-native-chat-find-text="true">prose needle</div>
        <div>tool needle</div>
      </div>
      <div>reasoning needle</div>
    </>
  )
  const target = { entryId: 'm1', occurrence: 0, navigationId: 1 }
  const v1 = mount(null, 'needle')(mixed, { target, extraTarget: null })
  expect(v1.find()).toMatchObject({ matchCount: 3, extraMatchCount: 2, activeIndex: 0 })
  v1.draw(mixed, { target, extraTarget: { index: 1, navigationId: 2 } })
  expect(v1.find().activeIndex).toBe(2)
  v1.unmount()
  const v2 = mount(null, 'typescript')(
    <div data-native-chat-find-entry="m1">
      <div data-native-chat-find-text="true">
        <NativeChatCodeBlock language="typescript" plain>
          <code>const typescript = true</code>
        </NativeChatCodeBlock>
      </div>
    </div>,
    { target, extraTarget: null }
  )
  expect(v2.find()).toMatchObject({ matchCount: 1, extraMatchCount: 0, activeIndex: 0 })
  v2.unmount()

  const mathMsg = {
    id: 'm1',
    role: 'assistant' as const,
    source: 'transcript' as const,
    timestamp: 1,
    blocks: [{ type: 'text' as const, text: 'Let $\\alpha$ cost $5' }]
  }
  expect(countNativeChatFindText(mathMsg, foldNativeChatFindQuery('\\alpha'))).toBe(0)
  expect(countNativeChatFindText(mathMsg, foldNativeChatFindQuery('$5'))).toBe(1)
  const streamNode = (
    <div data-native-chat-find-entry="m1">
      <div data-native-chat-find-text="true" data-native-chat-find-streaming="true">
        streaming freshword
      </div>
    </div>
  )
  const v3 = mount(null, 'freshword')(streamNode, {
    hostTotalMatches: 0,
    target: null,
    extraTarget: { index: 0, navigationId: 2 }
  })
  expect(v3.find()).toMatchObject({ matchCount: 1, extraMatchCount: 1, activeIndex: 0 })
  v3.draw(streamNode)
  expect(v3.find()).toMatchObject({ matchCount: 1, activeIndex: 0 })
})

it('suspends host Find in a hidden window and catches up once on show', async () => {
  vi.useFakeTimers()
  let visibility: DocumentVisibilityState = 'visible'
  const state = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  const show = (next: DocumentVisibilityState) =>
    act(() => {
      visibility = next
      document.dispatchEvent(new Event('visibilitychange'))
    })
  const run = vi.fn(async () => ({ totalMatches: 0, activeIndex: -1, match: null, navigation: [] }))
  const rootRef = { current: null }
  const tick = () => act(() => vi.advanceTimersByTimeAsync(500))
  try {
    const { rerender } = renderHook(
      (revision) =>
        useNativeChatHostFind({
          search: { run, revision },
          rootRef,
          query: 'needle',
          isVisible: true,
          restoredQuery: null
        }),
      { initialProps: 0 }
    )
    await tick()
    expect(run).toHaveBeenCalledTimes(1)
    show('hidden')
    for (let revision = 1; revision <= 60; revision += 1) {
      rerender(revision)
      await tick()
    }
    expect(run).toHaveBeenCalledTimes(1)
    show('visible')
    await tick()
    await tick()
    expect(run).toHaveBeenCalledTimes(2)
  } finally {
    state.mockRestore()
    vi.useRealTimers()
  }
})

it('keeps host Find projection and query grammar', () => {
  const spaceMsg: NativeChatMessage = {
    id: 's',
    role: 'assistant',
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text: `needle${' '.repeat(50_000)}x` }]
  }
  expect(countNativeChatFindText(spaceMsg, foldNativeChatFindQuery('needle'))).toBe(1)
  expect(
    splitStableMarkdownBlocks(
      `<details>\n\n${Array.from({ length: 1000 }, (_, i) => `p${i}`).join('\n\n')}\n\n</details>`
    ).length
  ).toBeGreaterThan(100)
  expect(
    countNativeChatFindMatches(
      `${'x'.repeat(4095)}\u{10400}${'y'.repeat(10)}`,
      foldNativeChatFindQuery('\u{10428}')
    )
  ).toBe(1)
  expect(nativeChatFindSegments('```Math\nneedle\n```')).toEqual(['needle'])
  expect(nativeChatFindSegments('```math\n\\alpha\n```')).toEqual([])
  expect(nativeChatFindSegments(`- item: ${'x'.repeat(70)}`).join('')).toContain('item: xxx')
  expect(nativeChatFindSegments('你好**needle。**你好')).toEqual(['你好', 'needle。', '你好'])
  expect(nativeChatFindSegments('https://example.com/foo。next')).toEqual([
    'https://example.com/foo',
    '。',
    'next'
  ])
  expect(
    nativeChatFindSegments('Hi [Bot: Helper](bot-chat:b1/abcdefghi) <b>now</b>').join(' ')
  ).toContain('@Helper')
  expect(NativeChatFindInputParams.safeParse({ query: '界'.repeat(700) }).success).toBe(false)
  expect(NativeChatFindInputParams.safeParse({ query: '界'.repeat(600) }).success).toBe(true)
})
