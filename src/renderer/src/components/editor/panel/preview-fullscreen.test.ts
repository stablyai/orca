import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetPreviewFullscreenForTests,
  canToggleEditorPreviewFullscreen,
  computeProportionalScrollTop,
  enterPreviewFullscreen,
  exitPreviewFullscreen,
  getPreviewFullscreenSurfaceId,
  shouldExitPreviewFullscreenOnEscape,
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
})
