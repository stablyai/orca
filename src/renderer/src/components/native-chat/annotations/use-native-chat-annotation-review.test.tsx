// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { TooltipProvider } from '../../ui/tooltip'
import CommentMarkdown from '../../comment-markdown/CommentMarkdown'
import { readNativeChatAnnotationAnchor } from './native-chat-annotation-anchor'
import { useNativeChatAnnotationLocate } from './use-native-chat-annotation-locate'
import { useNativeChatAnnotationReview } from './use-native-chat-annotation-review'
import { getNativeChatAnnotationsStore } from '@/store/native-chat/annotations/native-chat-annotations-store'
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

  it('immediately reports missingOriginal when the target message is already mounted without the quote', () => {
    const root = document.createElement('div')
    document.body.append(root)
    createReplyDom(root, 'mounted-reply', 'Completely different reply text.')
    const cancelNavigation = vi.fn()
    const revealFindMatch = vi.fn()
    // Mirrors useNativeChatNavigation: row is in slots so history jump lands without calling onFailed.
    const revealMessageRow = vi.fn()
    const { result } = renderHook(() =>
      useNativeChatAnnotationLocate({ current: root }, 'locate-mounted-missing', true, {
        current: { cancelNavigation, revealFindMatch, revealMessageRow }
      })
    )
    act(() => {
      result.current.locate({
        messageId: 'mounted-reply',
        quote: 'Quote no longer present in message',
        startOffset: 10
      })
    })
    expect(result.current.missingOriginal).toBe(true)
    expect(cancelNavigation).toHaveBeenCalledOnce()
    expect(revealMessageRow).not.toHaveBeenCalled()
    expect(revealFindMatch).not.toHaveBeenCalled()
  })

  it('reports missingOriginal promptly when a paged message mounts without the saved quote', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const cancelNavigation = vi.fn()
    const revealFindMatch = vi.fn()
    const revealMessageRow = vi.fn((messageId: string) => {
      createReplyDom(root, messageId, 'Paged reply whose content no longer matches.')
    })
    const { result } = renderHook(() =>
      useNativeChatAnnotationLocate({ current: root }, 'locate-paged-missing', true, {
        current: { cancelNavigation, revealFindMatch, revealMessageRow }
      })
    )
    act(() => {
      result.current.locate({
        messageId: 'old-reply',
        quote: 'Deleted quote text',
        startOffset: 0
      })
    })
    expect(revealMessageRow).toHaveBeenCalledWith('old-reply', expect.any(Function))
    await waitFor(() => expect(result.current.missingOriginal).toBe(true))
    expect(revealFindMatch).not.toHaveBeenCalled()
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

  it('preserves inline highlight, badge number and Locate across streamed-to-history CommentMarkdown reload and drifted offsets', async () => {
    class TestHighlight extends Set<Range> {}
    const registry = new Map<string, TestHighlight>()
    vi.stubGlobal('Highlight', TestHighlight)
    vi.stubGlobal('CSS', { highlights: registry })
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 120, 20))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 600)
    )

    const markdown = [
      'First paragraph introduces the problem with enough characters to mirror a multi-paragraph reply.',
      '',
      'Second paragraph contains the exact target sentence that should stay anchored after restart.',
      '',
      'Third paragraph wraps up.'
    ].join('\n')
    const targetSentence = 'exact target sentence that should stay anchored'

    // 1. Live streamed render (block-by-block growing=true, then settled).
    const streamedView = render(
      <div data-native-chat-root="">
        <div data-native-chat-annotation-message-id="msg-restart">
          <CommentMarkdown
            content={markdown}
            variant="document"
            growing
            data-native-chat-quote-source=""
          />
        </div>
      </div>
    )
    streamedView.rerender(
      <div data-native-chat-root="">
        <div data-native-chat-annotation-message-id="msg-restart">
          <CommentMarkdown
            content={markdown}
            variant="document"
            growing={false}
            data-native-chat-quote-source=""
          />
        </div>
      </div>
    )
    const p2Streamed = streamedView.container.querySelectorAll('p')[1]!
    const streamedIdx = p2Streamed.textContent!.indexOf(targetSentence)
    const streamedRange = document.createRange()
    streamedRange.setStart(p2Streamed.firstChild!, streamedIdx)
    streamedRange.setEnd(p2Streamed.firstChild!, streamedIdx + targetSentence.length)
    const streamedRoot =
      streamedView.container.querySelector<HTMLElement>('[data-native-chat-root]')
    if (!streamedRoot) {
      throw new Error('Missing streamed root')
    }
    const savedAnchor = readNativeChatAnnotationAnchor(streamedRoot, streamedRange)
    expect(savedAnchor).not.toBeNull()
    streamedView.unmount()

    // 2. Restart / history reload (whole-document growing=false) with BOTH exact saved anchor
    // and a drifted pre-fix anchor (+2 offset gap).
    const scopeKey = 'review-restart-recovery'
    const store = getNativeChatAnnotationsStore(scopeKey)
    store.add({ ...savedAnchor!, startOffset: savedAnchor!.startOffset + 2 }, 'Check this sentence')
    const revealFindMatch = vi.fn()
    const revealMessageRow = vi.fn()

    function HistoryHarness() {
      const rootRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef(null)
      const messageListRef = useRef({ revealFindMatch, revealMessageRow })
      const review = useNativeChatAnnotationReview({
        scopeKey,
        rootRef,
        composerRef,
        enabled: true,
        messageListRef
      })
      return (
        <TooltipProvider>
          <div ref={rootRef} data-native-chat-root="">
            <div data-native-chat-annotation-message-id="msg-restart">
              <CommentMarkdown
                content={markdown}
                variant="document"
                growing={false}
                data-native-chat-quote-source=""
              />
            </div>
            {review.tray}
          </div>
        </TooltipProvider>
      )
    }

    const historyView = render(<HistoryHarness />)
    // Confirm real CommentMarkdown history render emits inter-block newline text nodes and still produces identical offsets.
    const historySource = historyView.container.querySelector('[data-native-chat-quote-source]')!
    expect(
      Array.from(historySource.childNodes).some(
        (node) => node instanceof Text && node.data === '\n'
      )
    ).toBe(true)
    const p2History = historyView.container.querySelectorAll('p')[1]!
    const historyRange = document.createRange()
    historyRange.setStart(p2History.firstChild!, streamedIdx)
    historyRange.setEnd(p2History.firstChild!, streamedIdx + targetSentence.length)
    const historyRoot = historyView.container.querySelector<HTMLElement>('[data-native-chat-root]')
    if (!historyRoot) {
      throw new Error('Missing history root')
    }
    expect(readNativeChatAnnotationAnchor(historyRoot, historyRange)).toEqual(savedAnchor)
    // Inline highlight and numbered badge resolve immediately after restart.
    await waitFor(() => {
      const marker = historyView.container.querySelector<HTMLButtonElement>(
        '[data-native-chat-annotation-marker="1"]'
      )
      expect(marker).not.toBeNull()
    })
    const highlightedRanges = [...registry.values()].flatMap((hl) => [...hl])
    expect(highlightedRanges.some((r) => r.toString() === targetSentence)).toBe(true)

    // Clicking Locate in the popover scrolls directly to the resolved passage.
    fireEvent.click(historyView.getByRole('button', { name: /1 annotation/i }))
    const locateButton = await waitFor(() =>
      historyView.getByRole('button', { name: /Show original text/i })
    )
    fireEvent.click(locateButton)
    expect(revealFindMatch).toHaveBeenCalledOnce()
    expect(revealFindMatch.mock.calls[0]?.[0].toString()).toBe(targetSentence)
    expect(revealMessageRow).not.toHaveBeenCalled()
    expect(historyView.queryByText(/Original text is not currently displayed/i)).toBeNull()
  })

  it('shows the unavailable hint in the popover when Locate cannot find a missing quote in a rendered message', async () => {
    const scopeKey = 'review-missing-quote-hint'
    const store = getNativeChatAnnotationsStore(scopeKey)
    store.add(
      { messageId: 'reply-1', quote: 'Sentence no longer in reply', startOffset: 0 },
      'Check missing'
    )
    const revealFindMatch = vi.fn()
    const revealMessageRow = vi.fn()

    function MissingQuoteHarness() {
      const rootRef = useRef<HTMLDivElement>(null)
      const composerRef = useRef(null)
      const messageListRef = useRef({ revealFindMatch, revealMessageRow })
      const review = useNativeChatAnnotationReview({
        scopeKey,
        rootRef,
        composerRef,
        enabled: true,
        messageListRef
      })
      return (
        <TooltipProvider>
          <div ref={rootRef} data-native-chat-root="">
            <div data-native-chat-annotation-message-id="reply-1">
              <p data-native-chat-quote-source="">First passage and second passage.</p>
            </div>
            {review.tray}
          </div>
        </TooltipProvider>
      )
    }

    const view = render(<MissingQuoteHarness />)
    fireEvent.click(view.getByRole('button', { name: /1 annotation/i }))
    const locateButton = await waitFor(() =>
      view.getByRole('button', { name: /Show original text/i })
    )
    fireEvent.click(locateButton)
    await waitFor(() =>
      expect(view.getByRole('status').textContent).toContain(
        'Original text is not currently displayed.'
      )
    )
    expect(revealFindMatch).not.toHaveBeenCalled()
    expect(revealMessageRow).not.toHaveBeenCalled()
  })
})
