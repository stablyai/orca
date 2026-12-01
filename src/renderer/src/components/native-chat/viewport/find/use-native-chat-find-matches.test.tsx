// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import {
  useNativeChatFindMatches,
  type NativeChatFindExtraTarget,
  type NativeChatFindMatches
} from './use-native-chat-find-matches'
import type { NativeChatFindTarget } from './use-native-chat-host-find'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import {
  countNativeChatFindText,
  foldNativeChatFindQuery
} from '../../../../../../shared/native-chat/find/native-chat-find-text'

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1', conversation: 'claude:s1' }

function Transcript({
  restoredQuery,
  report,
  rows
}: {
  restoredQuery: string | null
  report: (find: NativeChatFindMatches) => void
  rows: readonly string[]
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const find = useNativeChatFindMatches({
    rootRef,
    barRef,
    query: 'cat',
    isVisible: true,
    revealMatch: () => {},
    restoredQuery
  })
  useLayoutEffect(() => {
    report(find)
  })
  return (
    <div ref={rootRef}>
      <div data-native-chat-transcript-column="">
        {rows.map((row) => (
          <div key={row} data-native-chat-row-key={row}>
            cat cat
          </div>
        ))}
      </div>
    </div>
  )
}

function mount(
  restoredQuery: string | null,
  rows: readonly string[] = ['m1', 'm2']
): {
  find: () => NativeChatFindMatches
  draw: (rows: readonly string[]) => void
  unmount: () => void
} {
  let latest: NativeChatFindMatches | null = null
  const at = (drawn: readonly string[]) => (
    <NativeChatViewTabContext value={TAB}>
      <Transcript restoredQuery={restoredQuery} report={(find) => (latest = find)} rows={drawn} />
    </NativeChatViewTabContext>
  )
  const view = render(at(rows))
  return {
    find: () => {
      if (!latest) {
        throw new Error('not rendered')
      }
      return latest
    },
    draw: (drawn) => view.rerender(at(drawn)),
    unmount: view.unmount
  }
}

beforeEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: [{ id: TAB.tabId } as Tab]
    }
  })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('a chat switched back to keeps the match Find had selected', () => {
  const first = mount(null)
  expect(first.find().matchCount).toBe(4)
  act(() => first.find().step(1))
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(2)
  first.unmount()
  const back = mount('cat')
  expect(back.find().activeIndex).toBe(2)
})

it("a chat whose kept match's row draws after the first search still lands on that match", async () => {
  const first = mount(null)
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(1)
  first.unmount()
  // Back with only the newest row drawn, as a remount starts at the end.
  const back = mount('cat', ['m2'])
  expect(back.find().activeIndex).toBe(0)
  await act(async () => {
    back.draw(['m1', 'm2'])
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  expect(back.find().activeIndex).toBe(1)
})

it('merges expanded tool/reasoning/streaming matches, skips code headers, aligns KaTeX, and preserves DOM fallback', () => {
  let latest: NativeChatFindMatches | null = null
  function HostView(p: {
    query: string
    target?: NativeChatFindTarget | null
    extraTarget?: NativeChatFindExtraTarget | null
    hostTotalMatches?: number
    children: ReactNode
  }) {
    const rootRef = useRef<HTMLDivElement>(null)
    const barRef = useRef<HTMLElement>(null)
    const f = useNativeChatFindMatches({
      rootRef,
      barRef,
      isVisible: true,
      restoredQuery: null,
      revealMatch: () => {},
      ...p
    })
    useLayoutEffect(() => {
      latest = f
    })
    return (
      <div ref={rootRef}>
        <div data-native-chat-transcript-column="">{p.children}</div>
      </div>
    )
  }
  const wrap = (p: Parameters<typeof HostView>[0]) => (
    <NativeChatViewTabContext value={TAB}>
      <HostView {...p} />
    </NativeChatViewTabContext>
  )
  const mixed = (
    <>
      <div data-native-chat-find-entry="m1">
        <div data-native-chat-find-text="true">prose needle</div>
        <div>tool needle</div>
      </div>
      <div>reasoning needle</div>
    </>
  )
  const v1 = render(
    wrap({
      query: 'needle',
      target: { entryId: 'm1', occurrence: 0, navigationId: 1 },
      extraTarget: null,
      children: mixed
    })
  )
  expect(latest).toMatchObject({ matchCount: 3, extraMatchCount: 2, activeIndex: 0 })
  v1.rerender(
    wrap({
      query: 'needle',
      target: { entryId: 'm1', occurrence: 0, navigationId: 1 },
      extraTarget: { index: 1, navigationId: 2 },
      children: mixed
    })
  )
  expect(latest!.activeIndex).toBe(2)
  v1.unmount()

  const v2 = render(
    wrap({
      query: 'typescript',
      target: { entryId: 'm1', occurrence: 0, navigationId: 1 },
      extraTarget: null,
      children: (
        <div data-native-chat-find-entry="m1">
          <div data-native-chat-find-text="true">
            <NativeChatCodeBlock language="typescript" plain>
              <code>const typescript = true</code>
            </NativeChatCodeBlock>
          </div>
        </div>
      )
    })
  )
  expect(latest).toMatchObject({ matchCount: 1, extraMatchCount: 0, activeIndex: 0 })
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
  const v3 = render(
    wrap({
      query: 'freshword',
      hostTotalMatches: 0,
      target: null,
      extraTarget: { index: 0, navigationId: 1 },
      children: streamNode
    })
  )
  expect(latest).toMatchObject({ matchCount: 1, extraMatchCount: 1, activeIndex: 0 })
  v3.rerender(wrap({ query: 'freshword', children: streamNode }))
  expect(latest).toMatchObject({ matchCount: 1, activeIndex: 0 })
})
