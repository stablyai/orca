// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  useNativeChatRailJumpLanding,
  type NativeChatRailJump
} from './use-native-chat-rail-jump-landing'

function slotsOf(ids: readonly string[]): NativeChatTranscriptSlot[] {
  return ids.map(
    (id) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: landing reads only a slot's kind and message id.
      ({ kind: 'message', message: { id }, turnKey: id }) as unknown as NativeChatTranscriptSlot
  )
}

/** A transcript window whose slot 1 holds an expanded tool run with a nested row numbered 3. */
function transcript(): { root: HTMLDivElement; outer: Map<number, HTMLElement> } {
  const root = document.createElement('div')
  const window = document.createElement('div')
  window.setAttribute('data-native-chat-window', '')
  root.append(window)
  const outer = new Map<number, HTMLElement>()
  for (const index of [0, 1, 2, 3, 4]) {
    const row = document.createElement('div')
    row.dataset.index = String(index)
    row.append(document.createElement('div'))
    if (index === 1) {
      const nested = document.createElement('div')
      nested.dataset.index = '3'
      nested.dataset.nestedToolRow = ''
      row.append(nested)
    }
    window.append(row)
    outer.set(index, row)
  }
  document.body.append(root)
  return { root, outer }
}

function land(
  slots: NativeChatTranscriptSlot[],
  messageId: string,
  root: HTMLDivElement,
  align?: (element: HTMLElement, edge?: 'start', inset?: number) => void,
  options?: Pick<NativeChatRailJump, 'highlight' | 'requireDrawnMessage' | 'onSettled'>
) {
  const scrollMessageToTop = vi.fn(align)
  const onActivate = vi.fn<(id: string) => void>()
  const release = vi.fn<(request: null) => void>()
  const controller = new AbortController()
  const railJump: NativeChatRailJump = {
    messageId,
    requestId: 1,
    signal: controller.signal,
    ...options
  }
  const scrollRef = { current: root }
  const { rerender, unmount } = renderHook(
    ({ rows, isVisible }: { rows: NativeChatTranscriptSlot[]; isVisible: boolean }) =>
      useNativeChatRailJumpLanding({
        railJump,
        slots: rows,
        scrollRef,
        isVisible,
        scrollMessageToTop,
        onActivate,
        release
      }),
    { initialProps: { rows: slots, isVisible: true } }
  )
  return {
    scrollMessageToTop,
    onActivate,
    release,
    rerender: (rows: NativeChatTranscriptSlot[], isVisible = true) => rerender({ rows, isVisible }),
    unmount,
    controller
  }
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.useRealTimers()
})

describe('useNativeChatRailJumpLanding', () => {
  it("lands on the window's own slot, not an earlier tool run's nested row with that index", () => {
    const { root, outer } = transcript()
    const { scrollMessageToTop, onActivate, release } = land(
      slotsOf(['a', 'b', 'c', 'd', 'e']),
      'd',
      root
    )
    expect(scrollMessageToTop).toHaveBeenCalledOnce()
    expect(scrollMessageToTop.mock.calls[0]?.[0]).toBe(outer.get(3))
    expect(onActivate).toHaveBeenCalledWith('d')
    expect(release).toHaveBeenCalledWith(null)
  })

  it('follows the message to its new index after rows load above it', () => {
    const { root, outer } = transcript()
    const { scrollMessageToTop } = land(slotsOf(['x', 'y', 'a', 'b', 'd']), 'd', root)
    expect(scrollMessageToTop.mock.calls[0]?.[0]).toBe(outer.get(4))
  })

  it('keeps the folded target pinned through remeasurement, then focuses it once', async () => {
    const { root, outer } = transcript()
    const slots = slotsOf(['lead'])
    const lead = slots[0]
    if (lead?.kind !== 'message') {
      throw new Error('Expected a message slot')
    }
    const target = { ...lead.message, id: 'target' }
    slots[0] = { ...lead, updates: [lead.message, target] }
    Object.defineProperties(root, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 240 }
    })
    let memberTop = 70
    const { scrollMessageToTop, onActivate, release } = land(
      slots,
      target.id,
      root,
      (_element, _edge, inset) => {
        root.scrollTop = memberTop + (inset ?? 0)
        memberTop = 190
      }
    )
    expect(release).not.toHaveBeenCalled()

    const member = document.createElement('div')
    member.dataset.nativeChatBotFoldMember = target.id
    member.tabIndex = -1
    member.getBoundingClientRect = () => new DOMRect(0, memberTop - root.scrollTop, 300, 28)
    outer.get(0)!.append(member)
    await waitFor(() => expect(document.activeElement).toBe(member))
    expect(root.scrollTop).toBe(186)
    expect(scrollMessageToTop).toHaveBeenCalledTimes(2)
    expect(scrollMessageToTop).toHaveBeenLastCalledWith(member, 'start', -4)
    expect(onActivate).toHaveBeenCalledExactlyOnceWith(target.id)
    expect(release).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('releases a request whose message left the transcript without scrolling or lighting it', () => {
    const { root } = transcript()
    const { scrollMessageToTop, onActivate, release } = land(slotsOf(['a', 'b']), 'gone', root)
    expect(scrollMessageToTop).not.toHaveBeenCalled()
    expect(onActivate).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith(null)
  })

  it.each([false, true])('bounds landing across streamed commits (cancel: %s)', (cancel) => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { root, outer } = transcript()
    const slots = slotsOf(['lead', 'reply'])
    const lead = slots[0]
    const reply = slots[1]
    if (lead?.kind !== 'message' || reply?.kind !== 'message') {
      throw new Error('Expected message slots')
    }
    const target = { ...lead.message, id: 'target' }
    slots[0] = { ...lead, updates: [lead.message, target] }
    Object.defineProperties(root, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 240 }
    })
    const member = document.createElement('div')
    member.dataset.nativeChatBotFoldMember = target.id
    member.tabIndex = -1
    member.getBoundingClientRect = () => new DOMRect(0, 90 - root.scrollTop, 300, 28)
    outer.get(0)!.append(member)
    const { onActivate, release, scrollMessageToTop, rerender, controller } = land(
      slots,
      target.id,
      root,
      (_row, _edge, inset) => {
        root.scrollTop = 90 + (inset ?? 0)
      }
    )
    for (let commit = 0; commit < 6; commit++) {
      act(() => {
        vi.advanceTimersToNextFrame()
        vi.advanceTimersToNextFrame()
      })
      if (commit === 0 && cancel) {
        controller.abort()
      }
      rerender([
        slots[0]!,
        {
          ...reply,
          message: {
            ...reply.message,
            blocks: [{ type: 'text', text: 'Word '.repeat(commit + 1) }]
          }
        }
      ])
    }
    expect(scrollMessageToTop).toHaveBeenCalledExactlyOnceWith(member, 'start', -4)
    expect(root.scrollTop).toBe(86)
    if (cancel) {
      expect(document.activeElement).not.toBe(member)
      expect(onActivate).not.toHaveBeenCalled()
      expect(release).not.toHaveBeenCalled()
    } else {
      expect(document.activeElement).toBe(member)
      expect(onActivate).toHaveBeenCalledExactlyOnceWith(target.id)
      expect(release).toHaveBeenCalledExactlyOnceWith(null)
    }
  })

  it('rejects folded status-only slots when requireDrawnMessage is true', () => {
    const { root } = transcript()
    const slots = slotsOf(['folded-row'])
    const first = slots[0]
    if (first?.kind !== 'message') {
      throw new Error('Expected message slot')
    }
    slots[0] = { ...first, drawsMessage: false }
    const onSettled = vi.fn()
    const { scrollMessageToTop, onActivate, release } = land(slots, 'folded-row', root, undefined, {
      requireDrawnMessage: true,
      onSettled
    })
    expect(scrollMessageToTop).not.toHaveBeenCalled()
    expect(onActivate).not.toHaveBeenCalled()
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
    expect(release).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('settles highlight jumps once on the matching animation frame or false on cancel/exhaustion', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { root, outer } = transcript()
    const row = outer.get(0)!
    row.dataset.nativeChatMessageId = 'drawn'
    const animate = vi.fn((_keyframes?: unknown, _options?: unknown) => ({
      onfinish: null,
      cancel: vi.fn()
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom does not implement Web Animations API on Element.
    row.animate = animate as unknown as HTMLElement['animate']

    const onMatched = vi.fn()
    const matched = land(slotsOf(['drawn']), 'drawn', root, undefined, {
      highlight: true,
      onSettled: onMatched
    })
    expect(onMatched).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersToNextFrame()
    })
    expect(animate).toHaveBeenCalledOnce()
    expect(onMatched).toHaveBeenCalledExactlyOnceWith(true)
    expect(matched.release).toHaveBeenCalledExactlyOnceWith(null)
    matched.unmount()
    expect(onMatched).toHaveBeenCalledTimes(1)

    const onCanceled = vi.fn()
    const canceled = land(slotsOf(['missing-id']), 'missing-id', root, undefined, {
      highlight: true,
      onSettled: onCanceled
    })
    expect(onCanceled).not.toHaveBeenCalled()
    act(() => {
      canceled.rerender(slotsOf(['missing-id']), false)
    })
    expect(onCanceled).toHaveBeenCalledExactlyOnceWith(false)
    canceled.controller.abort()
    expect(onCanceled).toHaveBeenCalledTimes(1)

    const onExhausted = vi.fn()
    const exhausted = land(slotsOf(['never-drawn']), 'never-drawn', root, undefined, {
      highlight: true,
      onSettled: onExhausted
    })
    for (let frame = 0; frame < 12; frame++) {
      act(() => {
        vi.advanceTimersToNextFrame()
      })
    }
    expect(onExhausted).toHaveBeenCalledExactlyOnceWith(false)
    expect(exhausted.onActivate).not.toHaveBeenCalled()
    expect(exhausted.release).toHaveBeenCalledExactlyOnceWith(null)
  })

  it('skips highlight and settles false once when a requireDrawnMessage slot folds before the highlight frame', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { root, outer } = transcript()
    const row = outer.get(0)!
    row.dataset.nativeChatMessageId = 'collapsing'
    const animate = vi.fn((_keyframes?: unknown, _options?: unknown) => ({
      onfinish: null,
      cancel: vi.fn()
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom does not implement Web Animations API on Element.
    row.animate = animate as unknown as HTMLElement['animate']

    const drawnSlots = slotsOf(['collapsing'])
    const first = drawnSlots[0]
    if (first?.kind !== 'message') {
      throw new Error('Expected message slot')
    }
    drawnSlots[0] = { ...first, drawsMessage: true }

    const onSettled = vi.fn()
    const landed = land(drawnSlots, 'collapsing', root, undefined, {
      highlight: true,
      requireDrawnMessage: true,
      onSettled
    })
    expect(onSettled).not.toHaveBeenCalled()

    // Before the highlight animation frame runs, the slot collapses into a status-only row.
    act(() => {
      landed.rerender([{ ...first, drawsMessage: false }])
    })
    act(() => {
      vi.advanceTimersToNextFrame()
    })

    expect(animate).not.toHaveBeenCalled()
    expect(landed.onActivate).not.toHaveBeenCalled()
    expect(onSettled).toHaveBeenCalledExactlyOnceWith(false)
    expect(landed.release).toHaveBeenCalledExactlyOnceWith(null)
    landed.unmount()
    expect(onSettled).toHaveBeenCalledTimes(1)
  })
})
