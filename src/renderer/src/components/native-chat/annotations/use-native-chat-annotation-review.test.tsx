// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { TooltipProvider } from '../../ui/tooltip'
import { useNativeChatAnnotationLocate } from './use-native-chat-annotation-locate'
import { useNativeChatAnnotationReview } from './use-native-chat-annotation-review'
import { getNativeChatAnnotationsStore } from './native-chat-annotations-store'
import { useNativeChatMessageListHandle } from '../messages/actions/use-native-chat-reveal-latest'
import type { NativeChatMessageListHandle } from '../messages/actions/use-native-chat-reveal-latest'

function createReplyDom(root: HTMLElement, id: string, text: string): HTMLElement {
  const row = document.createElement('div')
  row.dataset.nativeChatMessageId = id
  const source = document.createElement('p')
  source.dataset.nativeChatQuoteSource = ''
  source.textContent = text
  row.append(source)
  root.append(row)
  return source
}

beforeEach(() => {
  localStorage.clear()
  document.body.replaceChildren()
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', MockResizeObserver)
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useNativeChatAnnotationLocate', () => {
  it('scrolls to the quoted range via revealFindMatch rather than centering the parent element', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const source = createReplyDom(root, 'tall-reply', 'Top lines... target phrase at bottom')
    const scrollIntoView = vi.fn()
    source.scrollIntoView = scrollIntoView
    const revealFindMatch = vi.fn()
    const revealMessageRow = vi.fn()
    const { result } = renderHook(() =>
      useNativeChatAnnotationLocate({ current: root }, 'locate-range', true, {
        current: { revealFindMatch, revealMessageRow }
      })
    )
    act(() => {
      result.current.locate({
        messageId: 'tall-reply',
        quote: 'target phrase',
        startOffset: 13
      })
    })
    expect(revealFindMatch).toHaveBeenCalledOnce()
    const [range, bar] = revealFindMatch.mock.calls[0]!
    expect(range.toString()).toBe('target phrase')
    expect(bar).toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(revealMessageRow).not.toHaveBeenCalled()
  })

  it('uses range geometry on the transcript scroller when revealFindMatch is absent', () => {
    const root = document.createElement('div')
    const scroller = document.createElement('div')
    scroller.dataset.nativeChatScroll = ''
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000 })
    Object.defineProperty(scroller, 'clientHeight', { value: 400 })
    scroller.scrollTop = 0
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
    root.append(scroller)
    document.body.append(root)
    const source = createReplyDom(scroller, 'tall-reply', 'Long block with target at end')
    const scrollIntoView = vi.fn()
    source.scrollIntoView = scrollIntoView
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(10, 1180, 100, 20)
    )
    const { result } = renderHook(() =>
      useNativeChatAnnotationLocate({ current: root }, 'locate-scroller', true)
    )
    act(() => {
      result.current.locate({ messageId: 'tall-reply', quote: 'target', startOffset: 16 })
    })
    expect(scroller.scrollTop).toBe(990)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('requests bounded history paging via revealMessageRow and scrolls once the row mounts', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const revealFindMatch = vi.fn()
    const revealFindRow = vi.fn()
    const revealMessageRow = vi.fn((messageId: string) => {
      createReplyDom(root, messageId, 'Older paged passage')
    })
    const { result } = renderHook(() =>
      useNativeChatAnnotationLocate({ current: root }, 'locate-paged', true, {
        current: { revealFindMatch, revealFindRow, revealMessageRow }
      })
    )
    act(() => {
      result.current.locate({ messageId: 'old-reply', quote: 'paged', startOffset: 6 })
    })
    expect(revealMessageRow).toHaveBeenCalledWith('old-reply', expect.any(Function))
    expect(revealFindRow).not.toHaveBeenCalled()
    await waitFor(() => expect(revealFindMatch).toHaveBeenCalledOnce())
    expect(revealFindMatch.mock.calls[0]?.[0].toString()).toBe('paged')
    expect(result.current.missingOriginal).toBe(false)
  })

  it('keeps Find at zero pages while message reveal uses bounded history pages', () => {
    const revealItem = vi.fn()
    const handleRef: { current: NativeChatMessageListHandle | null } = { current: null }
    renderHook(() =>
      useNativeChatMessageListHandle(handleRef, {
        readerAtEnd: () => true,
        navigation: { beginNavigation: () => {}, revealItem },
        scrollToBottom: () => {},
        onSent: () => {},
        revealFindMatch: () => {},
        slots: []
      })
    )
    const onFailed = vi.fn()
    handleRef.current?.revealFindRow('msg-1', onFailed)
    expect(revealItem).toHaveBeenLastCalledWith('msg-1', onFailed, 0)
    handleRef.current?.revealMessageRow?.('msg-2', onFailed)
    expect(revealItem).toHaveBeenLastCalledWith('msg-2', onFailed, expect.any(Number))
    expect(revealItem.mock.calls[1]?.[2]).toBeGreaterThan(0)
  })

  it('cancels a pending history jump when locating an already-visible annotation', () => {
    const beginNavigation = vi.fn()
    const revealItem = vi.fn()
    const handleRef: { current: NativeChatMessageListHandle | null } = { current: null }
    renderHook(() =>
      useNativeChatMessageListHandle(handleRef, {
        readerAtEnd: () => true,
        navigation: { beginNavigation, revealItem },
        scrollToBottom: () => {},
        onSent: () => {},
        revealFindMatch: () => {},
        slots: []
      })
    )
    handleRef.current?.cancelNavigation?.()
    expect(beginNavigation).toHaveBeenCalledOnce()

    const root = document.createElement('div')
    document.body.append(root)
    createReplyDom(root, 'visible-reply', 'Visible passage text')
    const cancelNavigation = vi.fn()
    const revealFindMatch = vi.fn()
    const revealMessageRow = vi.fn()
    const { result } = renderHook(() =>
      useNativeChatAnnotationLocate({ current: root }, 'locate-cancel-pending', true, {
        current: { cancelNavigation, revealFindMatch, revealMessageRow }
      })
    )
    // Start paging for an off-screen annotation A, then locate already-visible annotation B.
    act(() => {
      result.current.locate({ messageId: 'older-reply', quote: 'Old quote', startOffset: 0 })
    })
    expect(revealMessageRow).toHaveBeenCalledWith('older-reply', expect.any(Function))
    act(() => {
      result.current.locate({
        messageId: 'visible-reply',
        quote: 'Visible passage',
        startOffset: 0
      })
    })
    expect(cancelNavigation).toHaveBeenCalledOnce()
    expect(revealFindMatch).toHaveBeenCalledOnce()
    expect(revealFindMatch.mock.calls[0]?.[0].toString()).toBe('Visible passage')
  })
})

describe('useNativeChatAnnotationReview', () => {
  function ReviewHarness({ scopeKey }: { scopeKey: string }) {
    const rootRef = useRef<HTMLDivElement>(null)
    const composerRef = useRef(null)
    const review = useNativeChatAnnotationReview({
      scopeKey,
      rootRef,
      composerRef,
      enabled: true
    })
    return (
      <TooltipProvider>
        <div ref={rootRef} data-native-chat-root="">
          <div data-native-chat-message-id="reply-1">
            <p data-native-chat-quote-source="">First passage and second passage.</p>
          </div>
          {review.tray}
        </div>
      </TooltipProvider>
    )
  }

  it('keeps the active editor text when its own marker is clicked again and switches when another is clicked', async () => {
    const scopeKey = 'review-marker-click'
    const store = getNativeChatAnnotationsStore(scopeKey)
    const first = store.add(
      { messageId: 'reply-1', quote: 'First passage', startOffset: 0 },
      'Original first'
    )
    const second = store.add(
      { messageId: 'reply-1', quote: 'second passage', startOffset: 18 },
      'Original second'
    )
    if (!first || !second) {
      throw new Error('Missing notes')
    }
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 80, 20))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 600)
    )
    const view = render(<ReviewHarness scopeKey={scopeKey} />)
    const marker1 = await waitFor(() =>
      view.container.querySelector<HTMLButtonElement>('[data-native-chat-annotation-marker="1"]')
    )
    const marker2 = view.container.querySelector<HTMLButtonElement>(
      '[data-native-chat-annotation-marker="2"]'
    )
    if (!marker1 || !marker2) {
      throw new Error('Missing markers')
    }

    fireEvent.click(marker1)
    const textarea = await waitFor(() => {
      const el = view.container.querySelector('textarea')
      expect(el).not.toBeNull()
      return el!
    })
    expect(textarea.value).toBe('Original first')
    fireEvent.change(textarea, { target: { value: 'Edited first' } })
    expect(store.getSnapshot().editor?.comment).toBe('Edited first')

    // Clicking the active editor's own marker must not revert it to the pre-save comment.
    fireEvent.click(marker1)
    expect(store.getSnapshot().editor?.id).toBe(first.id)
    expect(store.getSnapshot().editor?.comment).toBe('Edited first')

    // Clicking a different marker saves the first edit and opens the second note.
    fireEvent.click(marker2)
    expect(store.getSnapshot().notes.find((n) => n.id === first.id)?.comment).toBe('Edited first')
    expect(store.getSnapshot().editor?.id).toBe(second.id)
    expect(store.getSnapshot().editor?.comment).toBe('Original second')
  })

  it('closes the matching editor when deleting its annotation without recreating it, while keeping other editors open', async () => {
    const scopeKey = 'review-delete-active'
    const store = getNativeChatAnnotationsStore(scopeKey)
    const first = store.add(
      { messageId: 'reply-1', quote: 'First passage', startOffset: 0 },
      'First comment'
    )
    const second = store.add(
      { messageId: 'reply-1', quote: 'second passage', startOffset: 18 },
      'Second comment'
    )
    if (!first || !second) {
      throw new Error('Missing notes')
    }
    store.setEditor({ anchor: first, id: first.id, comment: 'In-progress edit' })
    const view = render(<ReviewHarness scopeKey={scopeKey} />)

    // Open popover listing saved notes.
    fireEvent.click(view.getByRole('button', { name: /2 annotations/i }))
    const deleteButtons = await waitFor(() => {
      const buttons = view.getAllByRole('button', { name: /Delete annotation/i })
      expect(buttons).toHaveLength(2)
      return buttons
    })

    // Deleting the non-active second note leaves the first note's editor open.
    fireEvent.click(deleteButtons[1]!)
    expect(store.getSnapshot().notes.map((n) => n.id)).toEqual([first.id])
    expect(store.getSnapshot().editor?.id).toBe(first.id)

    // Deleting the active first note closes its editor so saving cannot recreate it.
    const remainingDelete = view.getByRole('button', { name: /Delete annotation/i })
    fireEvent.click(remainingDelete)
    expect(store.getSnapshot().notes).toEqual([])
    expect(store.getSnapshot().editor).toBeUndefined()
  })
})
