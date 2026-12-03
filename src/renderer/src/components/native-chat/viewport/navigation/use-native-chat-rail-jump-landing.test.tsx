// @vitest-environment happy-dom

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatRailJumpLanding } from './use-native-chat-rail-jump-landing'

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
  align?: (element: HTMLElement, edge?: 'start', inset?: number) => void
) {
  const scrollMessageToTop = vi.fn(align)
  const onActivate = vi.fn<(id: string) => void>()
  const release = vi.fn<(request: null) => void>()
  renderHook(() =>
    useNativeChatRailJumpLanding({
      railJump: { messageId, requestId: 1, signal: new AbortController().signal },
      slots,
      scrollRef: { current: root },
      isVisible: true,
      scrollMessageToTop,
      onActivate,
      release
    })
  )
  return { scrollMessageToTop, onActivate, release }
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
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
})
