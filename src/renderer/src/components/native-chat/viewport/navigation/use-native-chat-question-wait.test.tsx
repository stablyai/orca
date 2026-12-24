// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  useNativeChatRailJumpLanding,
  type NativeChatRailJump
} from './use-native-chat-rail-jump-landing'

function questionSlot(): NativeChatTranscriptSlot {
  return {
    kind: 'message',
    message: { id: 'message', role: 'system', source: 'transcript', timestamp: null, blocks: [] },
    turnKey: undefined,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: false,
    drawsMessage: true,
    turnFolds: false,
    turnDiff: undefined,
    estimatedHeight: 24,
    needsYou: [{ uid: 'item', questionId: 'q', question: 'Question?' }]
  }
}
function questionElement(): HTMLElement {
  const element = document.createElement('div')
  element.dataset.botNeedsYouItem = 'item'
  element.dataset.botNeedsYouQuestion = 'q'
  return element
}
function transcript() {
  const root = document.createElement('div')
  const window = document.createElement('div')
  window.dataset.nativeChatWindow = ''
  const row = document.createElement('div')
  row.dataset.index = '0'
  window.append(row)
  root.append(window)
  document.body.append(root)
  return { root, outer: { get: (_index: number) => row } }
}
function land(
  slots: NativeChatTranscriptSlot[],
  messageId: string,
  root: HTMLDivElement,
  align?: (element: HTMLElement, edge?: 'start', inset?: number) => void,
  question?: Pick<NativeChatRailJump, 'botQuestion' | 'onFailed' | 'onLanded'>
) {
  const scrollMessageToTop = vi.fn(align)
  const onActivate = vi.fn<(id: string) => void>()
  const release = vi.fn<(request: null) => void>()
  const controller = new AbortController()
  const railJump = { messageId, requestId: 1, signal: controller.signal, ...question }
  const scrollRef = { current: root }
  const view = renderHook(
    ({ rows, jump }: { rows: NativeChatTranscriptSlot[]; jump: NativeChatRailJump }) =>
      useNativeChatRailJumpLanding({
        railJump: jump,
        slots: rows,
        scrollRef,
        isVisible: true,
        scrollMessageToTop,
        onActivate,
        release
      }),
    { initialProps: { rows: slots, jump: railJump } }
  )
  return {
    scrollMessageToTop,
    onActivate,
    release,
    controller,
    unmount: view.unmount,
    replace: (jump: NativeChatRailJump) => view.rerender({ rows: slots, jump })
  }
}
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
})
describe('question row wait', () => {
  it('keeps an ordinary row wait alive without a question deadline', async () => {
    vi.useFakeTimers()
    const { root, outer } = transcript()
    const row = outer.get(0)
    row.remove()
    const jump = land([questionSlot()], 'message', root)
    act(() => {
      vi.advanceTimersByTime(10000)
    })
    expect(jump.release).not.toHaveBeenCalled()
    const window = root.querySelector('[data-native-chat-window]')
    if (!window) {
      throw new Error('Expected the transcript window')
    }
    await act(async () => {
      window.append(row)
      await Promise.resolve()
    })
    expect(jump.onActivate).toHaveBeenCalledOnce()
    expect(jump.release).toHaveBeenCalledOnce()
  })
  it('fails a missing question once at the deadline and disconnects the wait', async () => {
    vi.useFakeTimers()
    const { root, outer } = transcript()
    const onFailed = vi.fn()
    const jump = land([questionSlot()], 'message', root, undefined, {
      botQuestion: { itemUid: 'item', questionId: 'q' },
      onFailed
    })
    act(() => {
      vi.advanceTimersByTime(4999)
    })
    expect(onFailed).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(onFailed).toHaveBeenCalledOnce()
    expect(jump.release).toHaveBeenCalledOnce()
    await act(async () => {
      outer.get(0).append(questionElement())
      await Promise.resolve()
    })
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onFailed).toHaveBeenCalledOnce()
    expect(jump.onActivate).not.toHaveBeenCalled()
  })

  it('lands a late question once and cancels its deadline', async () => {
    vi.useFakeTimers()
    const { root, outer } = transcript()
    const onFailed = vi.fn()
    const onLanded = vi.fn()
    const jump = land([questionSlot()], 'message', root, undefined, {
      botQuestion: { itemUid: 'item', questionId: 'q' },
      onFailed,
      onLanded
    })
    await act(async () => {
      outer.get(0).append(questionElement())
      await Promise.resolve()
    })
    expect(onLanded).toHaveBeenCalledOnce()
    expect(jump.release).toHaveBeenCalledOnce()
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onFailed).not.toHaveBeenCalled()
    expect(jump.onActivate).toHaveBeenCalledOnce()
  })

  it('does not release a newer request when the timeout callback aborts reentrantly', () => {
    vi.useFakeTimers()
    const { root } = transcript()
    let abort = (): void => {}
    const onFailed = vi.fn(() => abort())
    const jump = land([questionSlot()], 'message', root, undefined, {
      botQuestion: { itemUid: 'item', questionId: 'q' },
      onFailed
    })
    abort = () => jump.controller.abort()
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onFailed).toHaveBeenCalledOnce()
    expect(jump.release).not.toHaveBeenCalled()
  })

  it.each(['abort', 'unmount', 'supersession'])('does not fail a wait after %s', async (reason) => {
    vi.useFakeTimers()
    const { root, outer } = transcript()
    const onFailed = vi.fn()
    const jump = land([questionSlot()], 'message', root, undefined, {
      botQuestion: { itemUid: 'item', questionId: 'q' },
      onFailed
    })
    if (reason === 'unmount') {
      jump.unmount()
    } else if (reason === 'abort') {
      act(() => jump.controller.abort())
    } else {
      const replacement = new AbortController()
      act(() => {
        jump.controller.abort()
        jump.replace({ messageId: 'message', requestId: 2, signal: replacement.signal })
      })
    }
    await act(async () => {
      outer.get(0).append(questionElement())
      await Promise.resolve()
    })
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(onFailed).not.toHaveBeenCalled()
  })
})
