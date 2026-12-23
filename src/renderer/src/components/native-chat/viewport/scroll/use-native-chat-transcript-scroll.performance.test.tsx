// @vitest-environment happy-dom
// Perf contract (PR #52724): keyed transcript scroll and jump-padding state updaters
// must produce 0 identity changes and 0 extra commits for repeated identical calls.

import { act, cleanup, render } from '@testing-library/react'
import { useEffect, useRef, type UIEvent } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { nextKeyedTranscriptState, type KeyedTranscriptState } from '../keyed-transcript-state'
import { useNativeChatTranscriptScroll } from './use-native-chat-transcript-scroll'

const NOOP = (): void => {}
const RETURN_FALSE = (): boolean => false

describe('transcript keyed state and scroll perf contract', () => {
  afterEach(() => {
    cleanup()
  })

  it('produces 0 identity changes for repeated identical calls and updates on key or value changes', () => {
    let showJumpState: KeyedTranscriptState<boolean> = { key: 'chat-a', value: false }
    let showJumpIdentityChanges = 0
    for (let i = 0; i < 1000; i += 1) {
      const next = nextKeyedTranscriptState(showJumpState, 'chat-a', false)
      if (next !== showJumpState) {
        showJumpIdentityChanges += 1
        showJumpState = next
      }
    }
    expect(showJumpIdentityChanges).toBe(0)

    const shownTrue = nextKeyedTranscriptState(showJumpState, 'chat-a', true)
    expect(shownTrue).not.toBe(showJumpState)
    expect(shownTrue).toEqual({ key: 'chat-a', value: true })
    expect(nextKeyedTranscriptState(shownTrue, 'chat-a', true)).toBe(shownTrue)

    const swappedKey = nextKeyedTranscriptState(shownTrue, 'chat-b', true)
    expect(swappedKey).not.toBe(shownTrue)
    expect(swappedKey).toEqual({ key: 'chat-b', value: true })

    let jumpDrawnAboveState: KeyedTranscriptState<number> = { key: undefined, value: 0 }
    let jumpPxIdentityChanges = 0
    for (let i = 0; i < 1000; i += 1) {
      const next = nextKeyedTranscriptState(jumpDrawnAboveState, undefined, 0)
      if (next !== jumpDrawnAboveState) {
        jumpPxIdentityChanges += 1
        jumpDrawnAboveState = next
      }
    }
    expect(jumpPxIdentityChanges).toBe(0)

    const nonZeroPx = nextKeyedTranscriptState(jumpDrawnAboveState, 'chat-a', 24)
    expect(nonZeroPx).not.toBe(jumpDrawnAboveState)
    expect(nonZeroPx).toEqual({ key: 'chat-a', value: 24 })
    expect(nextKeyedTranscriptState(nonZeroPx, 'chat-a', 24)).toBe(nonZeroPx)
  })

  it('causes 0 extra commits across repeated identical scroll updates when showJump is unchanged', () => {
    let commits = 0
    const scroller = document.createElement('div')
    Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true })
    Object.defineProperty(scroller, 'scrollTop', {
      value: 1600,
      writable: true,
      configurable: true
    })
    const content = document.createElement('div')
    const scrollHolder: {
      onScroll: ((event: UIEvent<HTMLDivElement>) => void) | null
      readerLeavesEnd: (() => void) | null
      showJump: boolean
    } = { onScroll: null, readerLeavesEnd: null, showJump: false }

    function ScrollHarness({ transcriptKey }: { transcriptKey: string }) {
      const scrollRef = useRef<HTMLDivElement | null>(scroller)
      const contentRef = useRef<HTMLDivElement | null>(content)
      const scroll = useNativeChatTranscriptScroll({
        scrollRef,
        contentRef,
        itemCount: 20,
        isWorking: false,
        showsTailRow: false,
        isVisible: true,
        alignToViewportTop: RETURN_FALSE,
        isAlignPending: RETURN_FALSE,
        scrollToEnd: NOOP,
        restoreScrollOffset: NOOP,
        consumeProgrammaticScroll: RETURN_FALSE,
        reconcileReaderScroll: NOOP,
        transcriptKey
      })
      scrollHolder.onScroll = scroll.onScroll
      scrollHolder.readerLeavesEnd = scroll.readerLeavesEnd
      scrollHolder.showJump = scroll.showJump
      useEffect(() => {
        commits += 1
      })
      return null
    }

    const view = render(<ScrollHarness transcriptKey="chat-a" />)
    const baselineCommits = commits
    expect(scrollHolder.showJump).toBe(false)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal UIEvent for scroll handler test.
    const fakeEvent = { nativeEvent: new Event('scroll') } as unknown as UIEvent<HTMLDivElement>
    for (let i = 0; i < 50; i += 1) {
      act(() => {
        scrollHolder.onScroll?.(fakeEvent)
      })
    }
    expect(commits).toBe(baselineCommits)
    expect(scrollHolder.showJump).toBe(false)

    // Detaching above the threshold flips showJump to true once; further scroll events commit 0 times.
    scroller.scrollTop = 200
    act(() => {
      scrollHolder.readerLeavesEnd?.()
    })
    expect(scrollHolder.showJump).toBe(true)
    const afterDetachCommits = commits
    expect(afterDetachCommits).toBe(baselineCommits + 1)

    for (let i = 0; i < 50; i += 1) {
      act(() => {
        scroller.scrollTop = i % 2 === 0 ? 180 : 200
        scrollHolder.onScroll?.(fakeEvent)
      })
    }
    expect(commits).toBe(afterDetachCommits)
    expect(scrollHolder.showJump).toBe(true)

    // Returning to the bottom flips showJump back to false once.
    scroller.scrollTop = 1600
    act(() => {
      scrollHolder.onScroll?.(fakeEvent)
    })
    expect(scrollHolder.showJump).toBe(false)
    expect(commits).toBe(afterDetachCommits + 1)

    // Swapping transcriptKey resets to the new key and stays at 0 extra commits on repeated identical scrolls.
    view.rerender(<ScrollHarness transcriptKey="chat-b" />)
    expect(scrollHolder.showJump).toBe(false)
    act(() => {
      scrollHolder.onScroll?.(fakeEvent)
    })
    const settledChatBCommits = commits
    for (let i = 0; i < 50; i += 1) {
      act(() => {
        scrollHolder.onScroll?.(fakeEvent)
      })
    }
    expect(commits).toBe(settledChatBCommits)
    view.unmount()
  })
})
