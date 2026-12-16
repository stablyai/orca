// @vitest-environment happy-dom
import { act, render, renderHook, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BrowserAnnotatePaletteNotes } from '../palette/browser-annotate-palette-send'
import { BrowserPageAnnotationTray } from '../browser-page-annotation-tray'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPageAnnotation } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { requestBrowserAnnotationSendMenu } from '@/lib/browser-annotation-send-shortcut'
import { useAppStore } from '@/store/index'
import type { OpenAgentSendPopoverTargetModeArgs } from '@/store/slices/ui/ui-slice-contract-core'
import { useBrowserPageAnnotationSend } from './use-browser-page-annotation-send'
import { useBrowserAnnotationSendShortcut } from './use-browser-annotation-send-shortcut'
import type { BrowserChromeShortcutScope } from '../../describe-page/browser-page-types'

vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const RECT = { x: 10, y: 10, width: 100, height: 28 }
const STYLES = {
  display: 'block',
  position: 'static',
  width: '100px',
  height: '28px',
  margin: '0px',
  padding: '0px',
  color: 'rgb(0, 0, 0)',
  backgroundColor: 'rgba(0, 0, 0, 0)',
  border: '0px none',
  borderRadius: '0px',
  fontFamily: 'serif',
  fontSize: '32px',
  fontWeight: '700',
  lineHeight: 'normal',
  textAlign: 'start',
  zIndex: 'auto'
}

function annotation(browserPageId: string, id: string): BrowserPageAnnotation {
  return {
    id,
    browserPageId,
    comment: 'Fix this button',
    intent: 'change',
    priority: 'suggestion',
    createdAt: '2026-01-01T00:00:00.000Z',
    payload: {
      page: {
        sanitizedUrl: 'http://127.0.0.1/',
        title: 'Sample Report',
        viewportWidth: 800,
        viewportHeight: 600,
        scrollX: 0,
        scrollY: 0,
        devicePixelRatio: 1,
        capturedAt: '2026-01-01T00:00:00.000Z'
      },
      target: {
        tagName: 'h1',
        selector: 'h1',
        textSnippet: 'Sample Report',
        htmlSnippet: '<h1>Sample Report</h1>',
        attributes: {},
        accessibility: {
          role: 'heading',
          accessibleName: 'Sample Report',
          ariaLabel: null,
          ariaLabelledBy: null
        },
        rectViewport: RECT,
        rectPage: RECT,
        computedStyles: STYLES
      },
      nearbyText: [],
      ancestorPath: [],
      screenshot: null
    }
  }
}

const openMode = useAppStore.getState().openAgentSendPopoverTargetMode
let mode: OpenAgentSendPopoverTargetModeArgs | undefined

function useSendWithShortcut(
  scope: BrowserChromeShortcutScope,
  workspaceId?: string,
  paletteActive = false
) {
  const annotationSend = useBrowserPageAnnotationSend({
    browserTabId: 'page-1',
    worktreeId: 'folder-1'
  })
  useBrowserAnnotationSendShortcut(
    'page-1',
    annotationSend,
    paletteActive,
    scope === 'inactive'
      ? undefined
      : { workspaceId: workspaceId ?? '', chromeShortcutScope: scope }
  )
  return annotationSend
}

beforeEach(() => {
  mode = undefined
  useAppStore.setState({
    agentSendPopoverTargetMode: null,
    browserAnnotationsByPageId: {},
    openAgentSendPopoverTargetMode: (next) => {
      mode = next
      openMode(next)
    },
    closeAgentSendPopoverTargetMode: vi.fn()
  })
  useAppStore.getState().addBrowserPageAnnotation(annotation('page-1', 'note-1'))
  useAppStore.getState().addBrowserPageAnnotation(annotation('page-2', 'note-2'))
})

function SendMenus({ palette, drawer }: { palette: boolean; drawer: boolean }) {
  const send = useSendWithShortcut('focused', 'browser-1', palette)
  return (
    <TooltipProvider>
      {palette && (
        <BrowserAnnotatePaletteNotes
          count={1}
          short={false}
          notesOpen={drawer}
          onShowNotes={vi.fn()}
          sendOpen={send.annotationBannerSendOpen}
          onSendOpenChange={send.handleAnnotationBannerSendOpenChange}
          sendDisabled={false}
          sendMenu={<span>Palette targets</span>}
        />
      )}
      {(!palette || drawer) && (
        <BrowserPageAnnotationTray
          {...send}
          worktreeId="folder-1"
          onDismiss={palette ? vi.fn() : undefined}
        />
      )}
    </TooltipProvider>
  )
}

it.each([
  { palette: false, drawer: false },
  { palette: true, drawer: false },
  { palette: true, drawer: true }
])(
  'opens the mounted Send menu (palette=$palette, drawer=$drawer)',
  async ({ palette, drawer }) => {
    const view = render(<SendMenus palette={palette} drawer={drawer} />)
    try {
      act(() => {
        requestBrowserAnnotationSendMenu({ target: null, browserPageId: 'page-1' })
      })
      const menu = await screen.findByRole('menu')
      expect(menu.textContent?.includes('Palette targets')).toBe(palette)
    } finally {
      view.unmount()
    }
  }
)

describe('send notes shortcut ownership', () => {
  it('opens only the focused page menu and keeps the notes', () => {
    const mounted = renderHook(() => useSendWithShortcut('focused', 'browser-1'))
    act(() => {
      expect(requestBrowserAnnotationSendMenu({ target: null, browserPageId: 'page-2' })).toBeNull()
    })
    expect(mode).toBeUndefined()
    act(() => {
      expect(requestBrowserAnnotationSendMenu({ target: null, browserPageId: 'page-1' })).toBe(
        'opened'
      )
    })
    expect(mode?.id).toBe('browser-annotations:page-1:tray')
    expect(mode?.worktreeId).toBe('folder-1')
    expect(mode?.prompt).toContain('Fix this button')
    expect(useAppStore.getState().browserAnnotationsByPageId['page-1']).toHaveLength(1)
    mounted.unmount()
    expect(requestBrowserAnnotationSendMenu({ target: null, browserPageId: 'page-1' })).toBeNull()
  })

  it('does not fall back to review notes for an empty focused browser', () => {
    useAppStore.getState().clearBrowserPageAnnotations('page-1')
    const mounted = renderHook(() => useSendWithShortcut('focused'))
    expect(requestBrowserAnnotationSendMenu({ target: null })).toBe('empty')
    expect(mode).toBeUndefined()
    mounted.unmount()
  })

  it('ignores inactive panes and notes already in flight', () => {
    const { result, rerender, unmount } = renderHook(
      ({ scope }: { scope: 'focused' | 'inactive' }) => useSendWithShortcut(scope),
      { initialProps: { scope: 'inactive' } }
    )
    expect(requestBrowserAnnotationSendMenu({ target: null })).toBeNull()
    rerender({ scope: 'focused' })
    act(() => result.current.handleBrowserAnnotationsHandedOff(new Promise(() => {})))
    expect(requestBrowserAnnotationSendMenu({ target: null })).toBe('empty')
    expect(mode).toBeUndefined()
    unmount()
  })
})
