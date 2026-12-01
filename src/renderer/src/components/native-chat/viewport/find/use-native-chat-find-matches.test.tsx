// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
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

it('separates host-searched message prose from expanded tool and reasoning matches', () => {
  let latest: NativeChatFindMatches | null = null
  const revealed: string[] = []
  function HostTranscript({
    target,
    extraTarget
  }: {
    target: NativeChatFindTarget | null
    extraTarget: NativeChatFindExtraTarget | null
  }) {
    const rootRef = useRef<HTMLDivElement>(null)
    const barRef = useRef<HTMLElement>(null)
    const find = useNativeChatFindMatches({
      rootRef,
      barRef,
      query: 'needle',
      isVisible: true,
      revealMatch: (range) => revealed.push(range.toString()),
      target,
      extraTarget
    })
    useLayoutEffect(() => {
      latest = find
    })
    return (
      <div ref={rootRef}>
        <div data-native-chat-transcript-column="">
          <div data-native-chat-find-entry="m1">
            <div data-native-chat-find-text="true">prose needle here</div>
            <div data-testid="expanded-tool">tool needle output</div>
          </div>
          <div data-testid="expanded-reasoning">reasoning needle note</div>
        </div>
      </div>
    )
  }
  const renderHost = (
    target: NativeChatFindTarget | null,
    extraTarget: NativeChatFindExtraTarget | null
  ) => (
    <NativeChatViewTabContext value={TAB}>
      <HostTranscript target={target} extraTarget={extraTarget} />
    </NativeChatViewTabContext>
  )
  // Host selects occurrence 0 of m1: only prose matches count inside m1, while tool + reasoning are 2 extra matches.
  const view = render(renderHost({ entryId: 'm1', occurrence: 0, navigationId: 1 }, null))
  expect(latest!.matchCount).toBe(3)
  expect(latest!.extraMatchCount).toBe(2)
  expect(latest!.activeIndex).toBe(0)
  // Selecting the second extra match activates the reasoning match (overall index 2) and reveals it.
  view.rerender(
    renderHost({ entryId: 'm1', occurrence: 0, navigationId: 1 }, { index: 1, navigationId: 2 })
  )
  expect(latest!.activeIndex).toBe(2)
  expect(revealed.at(-1)).toBe('needle')
})

it('skips code-block language headers so searching a language name lands on the code occurrence', () => {
  let latest: NativeChatFindMatches | null = null
  const revealed: Range[] = []
  function CodeTranscript() {
    const rootRef = useRef<HTMLDivElement>(null)
    const barRef = useRef<HTMLElement>(null)
    const find = useNativeChatFindMatches({
      rootRef,
      barRef,
      query: 'typescript',
      isVisible: true,
      revealMatch: (range) => revealed.push(range),
      target: { entryId: 'm1', occurrence: 0, navigationId: 1 },
      extraTarget: null
    })
    useLayoutEffect(() => {
      latest = find
    })
    return (
      <div ref={rootRef}>
        <div data-native-chat-transcript-column="">
          <div data-native-chat-find-entry="m1">
            <div data-native-chat-find-text="true">
              <NativeChatCodeBlock language="typescript" plain>
                <code>const typescript = true</code>
              </NativeChatCodeBlock>
            </div>
          </div>
        </div>
      </div>
    )
  }
  render(
    <NativeChatViewTabContext value={TAB}>
      <CodeTranscript />
    </NativeChatViewTabContext>
  )
  expect(latest!.matchCount).toBe(1)
  expect(latest!.extraMatchCount).toBe(0)
  expect(latest!.activeIndex).toBe(0)
  expect(revealed.at(-1)?.toString()).toBe('typescript')
  const node = revealed.at(-1)?.startContainer
  const element = node instanceof Element ? node : node?.parentElement
  expect(element?.closest('[data-native-chat-code-content]')).not.toBeNull()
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
  function MathTranscript({
    query,
    extraTarget
  }: {
    query: string
    extraTarget: NativeChatFindExtraTarget | null
  }) {
    const rootRef = useRef<HTMLDivElement>(null)
    const barRef = useRef<HTMLElement>(null)
    const find = useNativeChatFindMatches({
      rootRef,
      barRef,
      query,
      isVisible: true,
      revealMatch: (range) => revealed.push(range),
      target: null,
      extraTarget
    })
    useLayoutEffect(() => {
      latest = find
    })
    return (
      <div ref={rootRef}>
        <div data-native-chat-transcript-column="">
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
        </div>
      </div>
    )
  }

  const view = render(
    <NativeChatViewTabContext value={TAB}>
      <MathTranscript query="α" extraTarget={{ index: 0, navigationId: 1 }} />
    </NativeChatViewTabContext>
  )
  expect(latest!.matchCount).toBe(1)
  expect(latest!.extraMatchCount).toBe(1)
  expect(latest!.activeIndex).toBe(0)
  const start = revealed.at(-1)?.startContainer
  const matchedElement = start instanceof Element ? start : start?.parentElement
  expect(matchedElement?.closest('.katex-html')).not.toBeNull()

  view.rerender(
    <NativeChatViewTabContext value={TAB}>
      <MathTranscript query="\alpha" extraTarget={null} />
    </NativeChatViewTabContext>
  )
  expect(latest!.matchCount).toBe(0)
  expect(latest!.extraMatchCount).toBe(0)
})

it('searches rendered bot mentions and activates the first DOM match when host Find falls back to DOM mode', () => {
  const mentionMessage = {
    id: 'm1',
    role: 'user' as const,
    source: 'transcript' as const,
    timestamp: 1,
    blocks: [{ type: 'text' as const, text: 'Ask [Bot: Helper](bot:helper-id) now' }]
  }
  expect(countNativeChatFindText(mentionMessage, foldNativeChatFindQuery('@Helper'))).toBe(1)

  let latest: NativeChatFindMatches | null = null
  function FallbackTranscript({ target }: { target: NativeChatFindTarget | null | undefined }) {
    const rootRef = useRef<HTMLDivElement>(null)
    const barRef = useRef<HTMLElement>(null)
    const find = useNativeChatFindMatches({
      rootRef,
      barRef,
      query: 'needle',
      isVisible: true,
      revealMatch: () => {},
      target
    })
    useLayoutEffect(() => {
      latest = find
    })
    return (
      <div ref={rootRef}>
        <div data-native-chat-transcript-column="">
          <div data-native-chat-find-entry="m1">
            <div data-native-chat-find-text="true">needle one needle two</div>
          </div>
        </div>
      </div>
    )
  }
  const view = render(
    <NativeChatViewTabContext value={TAB}>
      <FallbackTranscript target={null} />
    </NativeChatViewTabContext>
  )
  expect(latest!.matchCount).toBe(2)
  expect(latest!.activeIndex).toBe(-1)
  // Falling back from host mode (target: null) to DOM mode (target: undefined) activates match 0.
  view.rerender(
    <NativeChatViewTabContext value={TAB}>
      <FallbackTranscript target={undefined} />
    </NativeChatViewTabContext>
  )
  expect(latest!.matchCount).toBe(2)
  expect(latest!.activeIndex).toBe(0)
})
