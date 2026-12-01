// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
const NOOP = () => {}

function FindHarness({
  query,
  restoredQuery = null,
  target,
  extraTarget,
  hostTotalMatches,
  onReport,
  onReveal = NOOP,
  children
}: {
  query: string
  restoredQuery?: string | null
  target?: NativeChatFindTarget | null
  extraTarget?: NativeChatFindExtraTarget | null
  hostTotalMatches?: number
  onReport: (find: NativeChatFindMatches) => void
  onReveal?: (range: Range) => void
  children: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const find = useNativeChatFindMatches({
    rootRef,
    barRef,
    query,
    isVisible: true,
    revealMatch: onReveal,
    restoredQuery,
    target,
    extraTarget,
    hostTotalMatches
  })
  useLayoutEffect(() => {
    onReport(find)
  })
  return (
    <div ref={rootRef}>
      <div data-native-chat-transcript-column="">{children}</div>
    </div>
  )
}

function mount(restoredQuery: string | null, rows: readonly string[] = ['m1', 'm2']) {
  let latest: NativeChatFindMatches | null = null
  const at = (drawn: readonly string[]) => (
    <NativeChatViewTabContext value={TAB}>
      <FindHarness query="cat" restoredQuery={restoredQuery} onReport={(f) => (latest = f)}>
        {drawn.map((row) => (
          <div key={row} data-native-chat-row-key={row}>
            cat cat
          </div>
        ))}
      </FindHarness>
    </NativeChatViewTabContext>
  )
  const view = render(at(rows))
  return {
    find: () => latest!,
    draw: (drawn: readonly string[]) => view.rerender(at(drawn)),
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
  expect(mount('cat').find().activeIndex).toBe(2)
})

it("a chat whose kept match's row draws after the first search still lands on that match", async () => {
  const first = mount(null)
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(1)
  first.unmount()
  const back = mount('cat', ['m2'])
  expect(back.find().activeIndex).toBe(0)
  back.draw(['m1', 'm2'])
  await vi.waitFor(() => {
    expect(back.find()).toMatchObject({ matchCount: 4, activeIndex: 1 })
  })
})

it('separates host-searched message prose from expanded tool and reasoning matches', () => {
  let latest: NativeChatFindMatches | null = null
  const revealed: string[] = []
  const body = (
    <>
      <div data-native-chat-find-entry="m1">
        <div data-native-chat-find-text="true">prose needle here</div>
        <div data-testid="expanded-tool">tool needle output</div>
      </div>
      <div data-testid="expanded-reasoning">reasoning needle note</div>
    </>
  )
  const at = (
    target: NativeChatFindTarget | null,
    extraTarget: NativeChatFindExtraTarget | null
  ) => (
    <NativeChatViewTabContext value={TAB}>
      <FindHarness
        query="needle"
        target={target}
        extraTarget={extraTarget}
        onReport={(f) => (latest = f)}
        onReveal={(r) => revealed.push(r.toString())}
      >
        {body}
      </FindHarness>
    </NativeChatViewTabContext>
  )
  const view = render(at({ entryId: 'm1', occurrence: 0, navigationId: 1 }, null))
  expect(latest).toMatchObject({ matchCount: 3, extraMatchCount: 2, activeIndex: 0 })
  view.rerender(
    at({ entryId: 'm1', occurrence: 0, navigationId: 1 }, { index: 1, navigationId: 2 })
  )
  expect(latest!.activeIndex).toBe(2)
  expect(revealed.at(-1)).toBe('needle')
})

it('skips code-block language headers so searching a language name lands on the code occurrence', () => {
  let latest: NativeChatFindMatches | null = null
  const revealed: Range[] = []
  render(
    <NativeChatViewTabContext value={TAB}>
      <FindHarness
        query="typescript"
        target={{ entryId: 'm1', occurrence: 0, navigationId: 1 }}
        extraTarget={null}
        onReport={(f) => (latest = f)}
        onReveal={(r) => revealed.push(r)}
      >
        <div data-native-chat-find-entry="m1">
          <div data-native-chat-find-text="true">
            <NativeChatCodeBlock language="typescript" plain>
              <code>const typescript = true</code>
            </NativeChatCodeBlock>
          </div>
        </div>
      </FindHarness>
    </NativeChatViewTabContext>
  )
  expect(latest).toMatchObject({ matchCount: 1, extraMatchCount: 0, activeIndex: 0 })
  expect(revealed.at(-1)?.toString()).toBe('typescript')
  const node = revealed.at(-1)?.startContainer
  expect(
    (node instanceof Element ? node : node?.parentElement)?.closest(
      '[data-native-chat-code-content]'
    )
  ).not.toBeNull()
})

it('aligns visible KaTeX math with extra matches while excluding raw TeX syntax from host and DOM counts', () => {
  const mathMessage = {
    id: 'm1',
    role: 'assistant' as const,
    source: 'transcript' as const,
    timestamp: 1,
    blocks: [{ type: 'text' as const, text: 'Let $\\alpha$ cost $5' }]
  }
  expect(countNativeChatFindText(mathMessage, foldNativeChatFindQuery('\\alpha'))).toBe(0)
  expect(countNativeChatFindText(mathMessage, foldNativeChatFindQuery('α'))).toBe(0)
  expect(countNativeChatFindText(mathMessage, foldNativeChatFindQuery('Let'))).toBe(1)
  expect(countNativeChatFindText(mathMessage, foldNativeChatFindQuery('$5'))).toBe(1)

  let latest: NativeChatFindMatches | null = null
  const revealed: Range[] = []
  const at = (query: string, extraTarget: NativeChatFindExtraTarget | null) => (
    <NativeChatViewTabContext value={TAB}>
      <FindHarness
        query={query}
        target={null}
        extraTarget={extraTarget}
        onReport={(f) => (latest = f)}
        onReveal={(r) => revealed.push(r)}
      >
        <div data-native-chat-find-entry="m1">
          <div data-native-chat-find-text="true">
            Let{' '}
            <span data-math-source="$\alpha$">
              <span className="katex">
                <span
                  className="katex-mathml"
                  dangerouslySetInnerHTML={{
                    __html: '<math><mi>α</mi><annotation>\\alpha</annotation></math>'
                  }}
                />
                <span className="katex-html" aria-hidden="true">
                  <span className="mord mathnormal">α</span>
                </span>
              </span>
            </span>{' '}
            cost $5
          </div>
        </div>
      </FindHarness>
    </NativeChatViewTabContext>
  )
  const view = render(at('α', { index: 0, navigationId: 1 }))
  expect(latest).toMatchObject({ matchCount: 1, extraMatchCount: 1, activeIndex: 0 })
  const start = revealed.at(-1)?.startContainer
  expect(
    (start instanceof Element ? start : start?.parentElement)?.closest('.katex-html')
  ).not.toBeNull()
  view.rerender(at('\\alpha', null))
  expect(latest).toMatchObject({ matchCount: 0, extraMatchCount: 0 })
})

it('searches rendered bot mentions and activates the first DOM match when host Find falls back to DOM mode', () => {
  expect(
    countNativeChatFindText(
      {
        id: 'm1',
        role: 'user',
        source: 'transcript',
        timestamp: 1,
        blocks: [{ type: 'text', text: 'Ask [Bot: Helper](bot:helper-id) now' }]
      },
      foldNativeChatFindQuery('@Helper')
    )
  ).toBe(1)

  let latest: NativeChatFindMatches | null = null
  const at = (target: NativeChatFindTarget | null | undefined) => (
    <NativeChatViewTabContext value={TAB}>
      <FindHarness query="needle" target={target} onReport={(f) => (latest = f)}>
        <div data-native-chat-find-entry="m1">
          <div data-native-chat-find-text="true">needle one needle two</div>
        </div>
      </FindHarness>
    </NativeChatViewTabContext>
  )
  const view = render(at(null))
  expect(latest).toMatchObject({ matchCount: 2, activeIndex: -1 })
  view.rerender(at(undefined))
  expect(latest).toMatchObject({ matchCount: 2, activeIndex: 0 })
})

it('preserves on-screen DOM Find when host search is absent and keeps unsaved streaming prose findable', () => {
  let latest: NativeChatFindMatches | null = null
  const revealed: string[] = []
  const at = (
    hostTotalMatches?: number,
    target?: NativeChatFindTarget | null,
    extraTarget?: NativeChatFindExtraTarget | null
  ) => (
    <NativeChatViewTabContext value={TAB}>
      <FindHarness
        query="freshword"
        hostTotalMatches={hostTotalMatches}
        target={target}
        extraTarget={extraTarget}
        onReport={(f) => (latest = f)}
        onReveal={(r) => revealed.push(r.toString())}
      >
        <div data-native-chat-find-entry="m1">
          <div data-native-chat-find-text="true" data-native-chat-find-streaming="true">
            streaming freshword before checkpoint
          </div>
        </div>
      </FindHarness>
    </NativeChatViewTabContext>
  )
  const view = render(at(0, null, { index: 0, navigationId: 1 }))
  expect(latest).toMatchObject({ matchCount: 1, extraMatchCount: 1, activeIndex: 0 })
  expect(revealed.at(-1)).toBe('freshword')
  view.rerender(at(undefined, undefined, undefined))
  expect(latest).toMatchObject({ matchCount: 1, activeIndex: 0 })
})
