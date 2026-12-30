import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetPreviewFullscreenForTests,
  canToggleEditorPreviewFullscreen,
  computeProportionalScrollTop,
  enterPreviewFullscreen,
  exitPreviewFullscreen,
  findPrimaryPreviewScrollContainer,
  getPreviewFullscreenSurfaceId,
  selectExitScrollSnapshot,
  shouldExitPreviewFullscreenOnEscape,
  shouldExitPreviewFullscreenOnGuestEscape,
  togglePreviewFullscreen
} from './preview-fullscreen'

afterEach(() => {
  __resetPreviewFullscreenForTests()
})

describe('preview fullscreen state machine', () => {
  it('enforces a single active fullscreen surface and guards targeted exit', () => {
    expect(getPreviewFullscreenSurfaceId()).toBeNull()

    enterPreviewFullscreen('editor:tab-1')
    expect(getPreviewFullscreenSurfaceId()).toBe('editor:tab-1')

    enterPreviewFullscreen('doc-preview:page-2')
    expect(getPreviewFullscreenSurfaceId()).toBe('doc-preview:page-2')

    // Exiting a non-owning surface must not exit the current fullscreen surface.
    exitPreviewFullscreen('editor:tab-1')
    expect(getPreviewFullscreenSurfaceId()).toBe('doc-preview:page-2')

    togglePreviewFullscreen('doc-preview:page-2')
    expect(getPreviewFullscreenSurfaceId()).toBeNull()
  })

  it('exits on plain Escape only when no modal, overlay, IME, or handler consumes it', () => {
    const plainEscape = {
      key: 'Escape',
      defaultPrevented: false,
      isComposing: false,
      keyCode: 27,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false
    }

    expect(
      shouldExitPreviewFullscreenOnEscape(plainEscape, {
        activeModal: 'none',
        hasBlockingOverlay: false
      })
    ).toBe(true)

    expect(
      shouldExitPreviewFullscreenOnEscape(plainEscape, {
        activeModal: 'diagram-viewer',
        hasBlockingOverlay: false
      })
    ).toBe(false)

    expect(
      shouldExitPreviewFullscreenOnEscape(plainEscape, {
        activeModal: 'none',
        hasBlockingOverlay: true
      })
    ).toBe(false)

    expect(
      shouldExitPreviewFullscreenOnEscape(
        { ...plainEscape, defaultPrevented: true },
        { activeModal: 'none', hasBlockingOverlay: false }
      )
    ).toBe(false)

    expect(
      shouldExitPreviewFullscreenOnEscape(
        { ...plainEscape, isComposing: true },
        { activeModal: 'none', hasBlockingOverlay: false }
      )
    ).toBe(false)

    expect(
      shouldExitPreviewFullscreenOnEscape(
        { ...plainEscape, shiftKey: true },
        { activeModal: 'none', hasBlockingOverlay: false }
      )
    ).toBe(false)
  })

  it('enables fullscreen for Markdown and document previews, not plain source code', () => {
    const base = {
      activeFile: { mode: 'edit' as const },
      fileContent: { isBinary: false },
      isMarkdown: false,
      isMermaid: false,
      isSvg: false,
      isCsv: false,
      isNotebook: false,
      activeCustomEditor: null
    }

    expect(canToggleEditorPreviewFullscreen(base)).toBe(false)
    expect(
      canToggleEditorPreviewFullscreen({
        ...base,
        activeFile: { mode: 'markdown-preview' }
      })
    ).toBe(true)
    expect(canToggleEditorPreviewFullscreen({ ...base, isMarkdown: true })).toBe(true)
    expect(canToggleEditorPreviewFullscreen({ ...base, isMermaid: true })).toBe(true)
    expect(canToggleEditorPreviewFullscreen({ ...base, isCsv: true })).toBe(true)
    expect(canToggleEditorPreviewFullscreen({ ...base, isNotebook: true })).toBe(true)
    expect(
      canToggleEditorPreviewFullscreen({
        ...base,
        fileContent: { isBinary: true, isImage: true }
      })
    ).toBe(true)
  })

  it('preserves proportional scroll and exact bottom pinning across fullscreen reflows', () => {
    // Fullscreen scrolled to bottom -> exiting to narrow pane with taller scrollHeight stays pinned at bottom.
    expect(
      computeProportionalScrollTop({
        scrollTop: 600,
        previousMaxScroll: 600,
        nextMaxScroll: 1880
      })
    ).toBe(1880)

    // Within 4px bottom tolerance still pins cleanly to the new bottom.
    expect(
      computeProportionalScrollTop({
        scrollTop: 597,
        previousMaxScroll: 600,
        nextMaxScroll: 1880
      })
    ).toBe(1880)

    // Narrow scrolled to bottom -> entering fullscreen clamps to fullscreen bottom.
    expect(
      computeProportionalScrollTop({
        scrollTop: 1880,
        previousMaxScroll: 1880,
        nextMaxScroll: 600
      })
    ).toBe(600)

    // Mid-document position preserves proportional ratio across reflows in both directions.
    expect(
      computeProportionalScrollTop({
        scrollTop: 300,
        previousMaxScroll: 600,
        nextMaxScroll: 1880
      })
    ).toBe(940)

    // Top stays at 0.
    expect(
      computeProportionalScrollTop({
        scrollTop: 0,
        previousMaxScroll: 600,
        nextMaxScroll: 1880
      })
    ).toBe(0)
  })

  it('prefers the document viewport over an earlier overflowing TOC scroller', () => {
    const tocMatch = {}
    const makeNode = ({
      clientHeight,
      scrollHeight,
      insideToc = false
    }: {
      clientHeight: number
      scrollHeight: number
      insideToc?: boolean
    }) => ({
      clientHeight,
      scrollHeight,
      scrollTop: 0,
      isConnected: true,
      addEventListener: () => {},
      removeEventListener: () => {},
      closest: (selector: string) =>
        insideToc && selector === '.markdown-toc-panel' ? tocMatch : null
    })

    const tocScroller = makeNode({ clientHeight: 400, scrollHeight: 1200, insideToc: true })
    const markdownPreview = makeNode({ clientHeight: 400, scrollHeight: 2400 })
    const richDocScroller = makeNode({ clientHeight: 400, scrollHeight: 1800 })
    const nonOverflowingDoc = makeNode({ clientHeight: 900, scrollHeight: 800 })

    const markdownRoot = {
      querySelectorAll: (selector: string) => {
        if (selector === '.markdown-preview') {
          return [markdownPreview]
        }
        if (selector === '.scrollbar-editor') {
          return [tocScroller]
        }
        return []
      }
    }
    expect(findPrimaryPreviewScrollContainer(markdownRoot)).toBe(markdownPreview)

    const richRoot = {
      querySelectorAll: (selector: string) => {
        if (selector === '.rich-markdown-editor-shell .scrollbar-editor') {
          return [tocScroller, richDocScroller]
        }
        if (selector === '.scrollbar-editor') {
          return [tocScroller, richDocScroller]
        }
        return []
      }
    }
    expect(findPrimaryPreviewScrollContainer(richRoot)).toBe(richDocScroller)

    const fitsInFullscreenRoot = {
      querySelectorAll: (selector: string) => {
        if (selector === '.markdown-preview') {
          return [nonOverflowingDoc]
        }
        if (selector === '.scrollbar-editor') {
          return [tocScroller]
        }
        return []
      }
    }
    expect(findPrimaryPreviewScrollContainer(fitsInFullscreenRoot)).toBeNull()
  })

  it('falls back to the retained entry scroll snapshot only when fullscreen has no overflow', () => {
    const element = {
      clientHeight: 400,
      scrollHeight: 1400,
      scrollTop: 0,
      isConnected: true,
      addEventListener: () => {},
      removeEventListener: () => {},
      closest: () => null
    }
    const entrySnapshot = { element, scrollTop: 700, previousMaxScroll: 1000 }
    const fullscreenTopSnapshot = { element, scrollTop: 0, previousMaxScroll: 400 }

    expect(selectExitScrollSnapshot(null, entrySnapshot)).toBe(entrySnapshot)
    expect(selectExitScrollSnapshot(fullscreenTopSnapshot, entrySnapshot)).toBe(
      fullscreenTopSnapshot
    )
    expect(selectExitScrollSnapshot(null, null)).toBeNull()
  })

  it('gates page-scoped guest Escape on modals, overlays, and active inner browser tools', () => {
    expect(
      shouldExitPreviewFullscreenOnGuestEscape({
        activeModal: 'none',
        hasBlockingOverlay: false,
        hasActiveInnerMode: false
      })
    ).toBe(true)

    expect(
      shouldExitPreviewFullscreenOnGuestEscape({
        activeModal: 'none',
        hasBlockingOverlay: false,
        hasActiveInnerMode: true
      })
    ).toBe(false)

    expect(
      shouldExitPreviewFullscreenOnGuestEscape({
        activeModal: 'diagram-viewer',
        hasBlockingOverlay: false,
        hasActiveInnerMode: false
      })
    ).toBe(false)

    expect(
      shouldExitPreviewFullscreenOnGuestEscape({
        activeModal: 'none',
        hasBlockingOverlay: true,
        hasActiveInnerMode: false
      })
    ).toBe(false)
  })
})
