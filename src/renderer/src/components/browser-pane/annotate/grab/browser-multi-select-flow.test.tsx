// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserGrabPayload,
  BrowserGrabResult,
  BrowserNavigateGrabResult,
  BrowserPageAnnotation
} from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { formatBrowserAnnotationsAsMarkdown } from '../../../../../../shared/browser/annotations/browser-annotation-output'
import {
  INITIAL_BROWSER_OVERLAY_VIEWPORT,
  type BrowserOverlayViewport
} from '../../describe-page/browser-annotation-geometry'
import { BrowserGuestAnnotateOverlays } from '../browser-guest-annotate-overlays'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { BrowserGuestToolsTransport } from '../browser-guest-tools-transport'
import { useBrowserGrabShortcuts } from '../use-browser-grab-shortcuts'
import { useBrowserPageGrabAnnotations } from './use-browser-page-grab-annotations'
import { useGrabMode } from './useGrabMode'

const addedAnnotations: BrowserPageAnnotation[] = []
const mockStoreState = {
  keybindings: {},
  worktreesByRepo: {},
  unifiedTabsByWorktree: {},
  recordFeatureInteraction: () => {},
  addBrowserPageAnnotation: (annotation: BrowserPageAnnotation) => {
    addedAnnotations.push(annotation)
  }
}

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign(
    (select: (state: typeof mockStoreState) => unknown) => select(mockStoreState),
    { getState: () => mockStoreState, subscribe: () => () => {} }
  )
}))

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (select: (state: typeof mockStoreState) => unknown) => select(mockStoreState),
    { getState: () => mockStoreState, subscribe: () => () => {} }
  )
}))

vi.mock('../../host-guest/input/use-guest-escape', () => ({
  useGuestEscape: () => {}
}))

function makePayload(selector: string, tagName: string, text: string): BrowserGrabPayload {
  return {
    page: {
      sanitizedUrl: 'https://example.com/app',
      title: 'App',
      viewportWidth: 1280,
      viewportHeight: 720,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      capturedAt: `2026-12-02T00:00:00.${selector.length}Z`,
      selectionId: `sel-${selector}`
    },
    target: {
      tagName,
      selector,
      textSnippet: text,
      htmlSnippet: `<${tagName}>${text}</${tagName}>`,
      attributes: {},
      accessibility: { role: null, accessibleName: text, ariaLabel: null, ariaLabelledBy: null },
      rectViewport: { x: 10, y: 20, width: 120, height: 36 },
      rectPage: { x: 10, y: 20, width: 120, height: 36 },
      computedStyles: {
        display: 'flex',
        position: 'static',
        width: '120px',
        height: '36px',
        margin: '0px',
        padding: '0px',
        color: 'rgb(0, 0, 0)',
        backgroundColor: 'rgba(0, 0, 0, 0)',
        border: '0px none',
        borderRadius: '0px',
        fontFamily: 'Geist',
        fontSize: '14px',
        fontWeight: '400',
        lineHeight: '20px',
        textAlign: 'left',
        zIndex: 'auto'
      }
    },
    nearbyText: [],
    ancestorPath: ['main'],
    screenshot: null
  }
}

let clipboardWrites: string[] = []

beforeEach(() => {
  addedAnnotations.length = 0
  clipboardWrites = []
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: {
        writeClipboardText: async (text: string) => {
          clipboardWrites.push(text)
        }
      }
    }
  })
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('multi-element browser selection, clipboard copy/cut, and keyboard guard flow', () => {
  it('accumulates Shift+click picks, copies/cuts to clipboard, saves peer annotation, and guards textareas', async () => {
    const waiters: ((result: BrowserGrabResult) => void)[] = []
    const navigated: string[] = []
    const transport: BrowserGuestToolsTransport = {
      setGrabMode: async () => ({ ok: true }),
      awaitGrabSelection: () => new Promise<BrowserGrabResult>((resolve) => waiters.push(resolve)),
      cancelGrab: async () => true,
      grabPickedElementPresent: async () => true,
      captureSelectionScreenshot: async () => ({ ok: false, reason: 'none' }),
      extractHoverPayload: async () => ({ ok: false, reason: 'none' }),
      navigateGrabSelection: async ({ direction }) => {
        navigated.push(direction)
        return { ok: true, payload: makePayload('section.hero', 'section', 'Hero') }
      },
      setAnnotationViewportBridge: async () => true,
      onGrabPolicyRetired: () => () => {},
      onGrabModeToggle: () => () => {},
      onGrabActionShortcut: () => () => {}
    }

    const { result } = renderHook(() => {
      const grab = useGrabMode('page-1', transport, false)
      const grabAnnotations = useBrowserPageGrabAnnotations({
        browserTabId: 'page-1',
        isActive: true,
        grab,
        containerRef: { current: null },
        guestSurfaceRef: { current: null },
        setBrowserOverlayViewport: () => {},
        browserAnnotationsLength: 0
      })
      useBrowserGrabShortcuts({
        enabled: true,
        transport,
        browserTabId: 'page-1',
        workspaceId: 'ws-1',
        chromeShortcutScope: 'focused',
        markupIsActive: false,
        startGrabIntent: grabAnnotations.startGrabIntent,
        handleGrabActionShortcut: grabAnnotations.handleGrabActionShortcut,
        hasSelectedElements:
          grabAnnotations.selectedPayloads.length > 0 ||
          grabAnnotations.pendingAnnotationPayload !== null,
        onCopySelection: grabAnnotations.handleCopySelectedElements,
        onCutSelection: grabAnnotations.handleCutSelectedElements,
        onNavigateSelection: grabAnnotations.handleNavigateGrabSelection,
        grabIsInteractive: grab.state !== 'idle' && grab.state !== 'error'
      })
      return { grab, grabAnnotations }
    })

    // Start annotate mode.
    act(() => {
      result.current.grabAnnotations.startGrabIntent('annotate')
    })
    await waitFor(() => expect(waiters.length).toBe(1))

    // Two additive picks accumulate peer elements while staying armed.
    const first = makePayload('button.primary', 'button', 'Start trial')
    const second = makePayload('h1.title', 'h1', 'Pricing')
    act(() => {
      waiters.shift()!({ opId: 'op-1', kind: 'selected', payload: first, additive: true })
    })
    await waitFor(() => expect(result.current.grabAnnotations.selectedPayloads).toHaveLength(1))
    await waitFor(() => expect(waiters.length).toBe(1))

    act(() => {
      waiters.shift()!({ opId: 'op-2', kind: 'selected', payload: second, additive: true })
    })
    await waitFor(() => expect(result.current.grabAnnotations.selectedPayloads).toHaveLength(2))

    // ArrowUp off editable target navigates DOM hierarchy.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true }))
    })
    expect(navigated).toEqual(['up'])

    // Typing inside a textarea must NEVER trigger DOM nav or cut.
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      )
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'x',
          ctrlKey: true,
          metaKey: true,
          bubbles: true,
          cancelable: true
        })
      )
    })
    expect(navigated).toEqual(['up'])
    expect(clipboardWrites).toHaveLength(0)

    // Copy selected elements produces numbered structured text ready to paste into agent chat.
    act(() => {
      result.current.grabAnnotations.handleCopySelectedElements()
    })
    await waitFor(() => expect(clipboardWrites).toHaveLength(1))
    expect(clipboardWrites[0]).toContain('Attached browser context (2 elements)')
    expect(clipboardWrites[0]).toContain('[1] <button> "Start trial"')
    expect(clipboardWrites[0]).toContain('[2] <h1> "Pricing"')

    // Open annotation card from multi-selection while grab.state is still 'awaiting',
    // then step Up to parent — both pending anchor and selectedPayloads must update.
    act(() => {
      result.current.grabAnnotations.handleOpenPendingFromSelection()
    })
    expect(result.current.grab.state).toBe('awaiting')
    expect(result.current.grabAnnotations.pendingAnnotationPayload).toBe(second)
    act(() => {
      result.current.grabAnnotations.handleNavigateGrabSelection?.('up')
    })
    await waitFor(() =>
      expect(result.current.grabAnnotations.pendingAnnotationPayload?.target.selector).toBe(
        'section.hero'
      )
    )
    expect(result.current.grabAnnotations.selectedPayloads.map((p) => p.target.selector)).toEqual([
      'button.primary',
      'section.hero'
    ])

    act(() => {
      result.current.grabAnnotations.handleAddBrowserAnnotation('Align [1] with [2]', 'change')
    })
    expect(addedAnnotations).toHaveLength(1)
    expect(addedAnnotations[0].payload.target.selector).toBe('button.primary')
    expect(addedAnnotations[0].additionalPayloads?.[0]?.target.selector).toBe('section.hero')
    expect(formatBrowserAnnotationsAsMarkdown(addedAnnotations)).toContain(
      '### 1. 2 selected elements'
    )

    // Re-select and Cut copies to clipboard AND clears the active selection.
    await waitFor(() => expect(waiters.length).toBeGreaterThanOrEqual(2))
    act(() => {
      waiters.pop()!({ opId: 'op-rearmed', kind: 'selected', payload: first, additive: true })
    })
    await waitFor(() => expect(result.current.grabAnnotations.selectedPayloads).toHaveLength(1))
    act(() => {
      result.current.grabAnnotations.handleCutSelectedElements()
    })
    await waitFor(() => expect(result.current.grabAnnotations.selectedPayloads).toHaveLength(0))
    expect(clipboardWrites).toHaveLength(2)
    expect(clipboardWrites[1]).toContain('Selector: button.primary')
  })

  it('does not clear a newer selection or pending card when an earlier async Cut finishes', async () => {
    const clipboardResolvers: (() => void)[] = []
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ui: {
          writeClipboardText: (text: string) =>
            new Promise<void>((resolve) => {
              clipboardWrites.push(text)
              clipboardResolvers.push(resolve)
            })
        }
      }
    })

    const waiters: ((result: BrowserGrabResult) => void)[] = []
    const transport: BrowserGuestToolsTransport = {
      setGrabMode: async () => ({ ok: true }),
      awaitGrabSelection: () => new Promise<BrowserGrabResult>((resolve) => waiters.push(resolve)),
      cancelGrab: async () => true,
      grabPickedElementPresent: async () => true,
      captureSelectionScreenshot: async () => ({ ok: false, reason: 'none' }),
      extractHoverPayload: async () => ({ ok: false, reason: 'none' }),
      setAnnotationViewportBridge: async () => true,
      onGrabPolicyRetired: () => () => {},
      onGrabModeToggle: () => () => {},
      onGrabActionShortcut: () => () => {}
    }

    const { result } = renderHook(() => {
      const grab = useGrabMode('page-1', transport, false)
      const grabAnnotations = useBrowserPageGrabAnnotations({
        browserTabId: 'page-1',
        isActive: true,
        grab,
        containerRef: { current: null },
        guestSurfaceRef: { current: null },
        setBrowserOverlayViewport: () => {},
        browserAnnotationsLength: 0
      })
      return { grab, grabAnnotations }
    })

    act(() => {
      result.current.grabAnnotations.startGrabIntent('annotate')
    })
    await waitFor(() => expect(waiters).toHaveLength(1))

    const first = makePayload('button.primary', 'button', 'Start trial')
    const second = makePayload('h1.title', 'h1', 'Pricing')
    act(() => {
      waiters.shift()!({ opId: 'op-1', kind: 'selected', payload: first, additive: true })
    })
    await waitFor(() => expect(result.current.grabAnnotations.selectedPayloads).toHaveLength(1))
    await waitFor(() => expect(waiters).toHaveLength(1))

    // Start Cut while clipboard IPC stays pending.
    act(() => {
      expect(result.current.grabAnnotations.handleCutSelectedElements()).toBe(true)
    })
    expect(clipboardResolvers).toHaveLength(1)

    // User makes a newer selection and opens the pending annotation card before clipboard IPC resolves.
    act(() => {
      waiters.shift()!({ opId: 'op-2', kind: 'selected', payload: second, additive: true })
    })
    await waitFor(() => expect(result.current.grabAnnotations.selectedPayloads).toHaveLength(2))
    act(() => {
      result.current.grabAnnotations.handleOpenPendingFromSelection()
    })
    expect(result.current.grabAnnotations.pendingAnnotationPayload).toBe(second)

    // Completing the stale Cut must leave the newer selection and pending card intact.
    await act(async () => {
      clipboardResolvers.shift()!()
      await Promise.resolve()
    })
    expect(result.current.grabAnnotations.selectedPayloads.map((p) => p.target.selector)).toEqual([
      'button.primary',
      'h1.title'
    ])
    expect(result.current.grabAnnotations.pendingAnnotationPayload).toBe(second)

    // Cut still clears surviving chips and pending card if the grab stream transitions into error.
    await waitFor(() => expect(waiters).toHaveLength(1))
    act(() => {
      waiters.shift()!({ opId: 'op-err', kind: 'error', reason: 'Connection lost' })
    })
    await waitFor(() => expect(result.current.grab.state).toBe('error'))
    act(() => {
      expect(result.current.grabAnnotations.handleCutSelectedElements()).toBe(true)
    })
    await act(async () => {
      clipboardResolvers.shift()!()
      await Promise.resolve()
    })
    expect(result.current.grabAnnotations.selectedPayloads).toEqual([])
    expect(result.current.grabAnnotations.pendingAnnotationPayload).toBeNull()
  })
})

describe('host grab shortcuts across keyboard layouts', () => {
  const transport = {
    onGrabModeToggle: () => () => {},
    onGrabActionShortcut: () => () => {}
  }

  function renderShortcuts(platform: 'darwin' | 'linux') {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      platform === 'darwin' ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' : 'Mozilla/5.0 (X11)'
    )
    const onCutSelection = vi.fn(() => true)
    const handleGrabActionShortcut = vi.fn()
    renderHook(() =>
      useBrowserGrabShortcuts({
        transport,
        browserTabId: 'page-1',
        workspaceId: 'ws-1',
        chromeShortcutScope: 'focused',
        markupIsActive: false,
        startGrabIntent: () => {},
        handleGrabActionShortcut,
        hasSelectedElements: true,
        onCutSelection,
        grabIsInteractive: true
      })
    )
    const target = document.createElement('div')
    document.body.appendChild(target)
    const press = (init: KeyboardEventInit, on: EventTarget = target): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      act(() => {
        on.dispatchEvent(event)
      })
      return event
    }
    return { onCutSelection, handleGrabActionShortcut, press }
  }

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['linux', { ctrlKey: true }],
    ['darwin', { metaKey: true }]
  ] as const)('cuts on a non-Latin layout by physical KeyX (%s)', (platform, mod) => {
    const { onCutSelection, press } = renderShortcuts(platform)
    const event = press({ key: 'ч', code: 'KeyX', ...mod })
    expect(onCutSelection).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('follows the produced Latin letter on remapped layouts', () => {
    const { onCutSelection, press } = renderShortcuts('linux')
    // Dvorak: physical KeyB types x; physical KeyX types q.
    press({ key: 'x', code: 'KeyB', ctrlKey: true })
    expect(onCutSelection).toHaveBeenCalledTimes(1)
    press({ key: 'q', code: 'KeyX', ctrlKey: true })
    expect(onCutSelection).toHaveBeenCalledTimes(1)
  })

  it('keeps editable targets, extra modifiers, and the wrong primary modifier out of cut', () => {
    const { onCutSelection, press } = renderShortcuts('darwin')
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    press({ key: 'ч', code: 'KeyX', metaKey: true }, textarea)
    press({ key: 'Ч', code: 'KeyX', metaKey: true, shiftKey: true })
    press({ key: 'ч', code: 'KeyX', metaKey: true, altKey: true })
    press({ key: 'ч', code: 'KeyX', ctrlKey: true })
    expect(onCutSelection).not.toHaveBeenCalled()
  })

  it('maps unmodified C/S picks by physical key on non-Latin layouts', () => {
    const { handleGrabActionShortcut, press } = renderShortcuts('linux')
    press({ key: 'с', code: 'KeyC' })
    press({ key: 'ы', code: 'KeyS' })
    // Dvorak: physical KeyI types c; physical KeyC types j and is not a pick.
    press({ key: 'c', code: 'KeyI' })
    press({ key: 'j', code: 'KeyC' })
    expect(handleGrabActionShortcut.mock.calls).toEqual([['c'], ['s'], ['c']])
  })

  it('swallows held arrow-key repeats without dispatching DOM navigation', () => {
    const onNavigateSelection = vi.fn()
    renderHook(() =>
      useBrowserGrabShortcuts({
        transport,
        browserTabId: 'page-1',
        workspaceId: 'ws-1',
        chromeShortcutScope: 'focused',
        markupIsActive: false,
        startGrabIntent: () => {},
        handleGrabActionShortcut: () => {},
        hasSelectedElements: true,
        onNavigateSelection,
        grabIsInteractive: true
      })
    )
    const target = document.createElement('div')
    document.body.appendChild(target)

    const initial = new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      bubbles: true,
      cancelable: true,
      repeat: false
    })
    const repeated = new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      bubbles: true,
      cancelable: true,
      repeat: true
    })
    act(() => {
      target.dispatchEvent(initial)
      target.dispatchEvent(repeated)
    })

    expect(initial.defaultPrevented).toBe(true)
    expect(repeated.defaultPrevented).toBe(true)
    expect(onNavigateSelection).toHaveBeenCalledTimes(1)
    expect(onNavigateSelection).toHaveBeenCalledWith('up')
  })
})

describe('pending annotation card continuity across retargeting and anchor chip removal', () => {
  it('keeps pasted images, comment, and intent intact across parent retarget and anchor removal without leaving orphaned drafts', async () => {
    const savedImagePath = '/tmp/orca-pasted-annotation.png'
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ui: {
          writeClipboardText: async (text: string) => {
            clipboardWrites.push(text)
          },
          saveClipboardImageAsTempFile: async () => savedImagePath
        }
      }
    })

    const waiters: ((result: BrowserGrabResult) => void)[] = []
    const first = makePayload('button.primary', 'button', 'Start trial')
    const second = makePayload('h1.title', 'h1', 'Pricing')
    const parent = makePayload('section.hero', 'section', 'Hero')
    const pendingNavResolvers: ((result: BrowserNavigateGrabResult) => void)[] = []
    const transport: BrowserGuestToolsTransport = {
      setGrabMode: async () => ({ ok: true }),
      awaitGrabSelection: () => new Promise<BrowserGrabResult>((resolve) => waiters.push(resolve)),
      cancelGrab: async () => true,
      grabPickedElementPresent: async () => true,
      captureSelectionScreenshot: async () => ({ ok: false, reason: 'none' }),
      extractHoverPayload: async () => ({ ok: false, reason: 'none' }),
      navigateGrabSelection: () =>
        new Promise<BrowserNavigateGrabResult>((resolve) => {
          pendingNavResolvers.push(resolve)
        }),
      setAnnotationViewportBridge: async () => true,
      onGrabPolicyRetired: () => () => {},
      onGrabModeToggle: () => () => {},
      onGrabActionShortcut: () => () => {}
    }

    let latestApi: {
      startAnnotate: () => void
      openPending: () => void
      navigateUp: () => void
    } | null = null

    function Harness() {
      const containerRef = useRef<HTMLDivElement | null>(null)
      const guestSurfaceRef = useRef<HTMLDivElement | null>(null)
      const [viewport, setViewport] = useState<BrowserOverlayViewport>(
        INITIAL_BROWSER_OVERLAY_VIEWPORT
      )
      const grab = useGrabMode('page-1', transport, false)
      const grabAnnotations = useBrowserPageGrabAnnotations({
        browserTabId: 'page-1',
        isActive: true,
        grab,
        containerRef,
        guestSurfaceRef,
        setBrowserOverlayViewport: setViewport,
        browserAnnotationsLength: 0
      })
      latestApi = {
        startAnnotate: () => grabAnnotations.startGrabIntent('annotate'),
        openPending: grabAnnotations.handleOpenPendingFromSelection,
        navigateUp: () => grabAnnotations.handleNavigateGrabSelection?.('up')
      }
      const annotationSend: Parameters<typeof BrowserGuestAnnotateOverlays>[0]['annotationSend'] = {
        browserAnnotations: [],
        annotationBannerSendOpen: false,
        annotationTraySendOpen: false,
        handleAnnotationBannerSendOpenChange: () => {},
        handleAnnotationTraySendOpenChange: () => {},
        activeGroupId: undefined,
        browserAnnotationsPrompt: '',
        sendableImagePaths: [],
        includePageDetails: false,
        handleIncludePageDetailsChange: () => {},
        handleBrowserAnnotationsSentToAgent: () => {},
        handleBrowserAnnotationsHandedOff: () => {},
        canSendBrowserAnnotations: () => false,
        handleCopyBrowserAnnotations: () => {},
        handleClearBrowserAnnotations: () => {},
        browserAnnotationsCopied: false,
        createBrowserAnnotationsClearRequest: () => ({ description: '', clear: async () => true }),
        sendableAnnotationCount: 0,
        handleDeleteBrowserAnnotation: () => {},
        handleUpdateBrowserAnnotation: () => {}
      }
      const toolSwitch: NonNullable<
        Parameters<typeof BrowserGuestAnnotateOverlays>[0]['toolSwitch']
      > = {
        activeTool: 'annotate',
        toolTargetId: 'page-1',
        drawOwner: 'page-1',
        drawSession: 0,
        drawWaitingForPage: false,
        restoredShapes: undefined,
        selectTool: () => {},
        selectToolByKey: () => {},
        toggleTool: () => {},
        exit: () => {},
        reportShapes: () => {}
      }

      return (
        <TooltipProvider>
          <div ref={containerRef}>
            <div ref={guestSurfaceRef} />
            <BrowserGuestAnnotateOverlays
              grab={grab}
              annotationSend={annotationSend}
              grabAnnotations={grabAnnotations}
              containerRef={containerRef}
              guestSurfaceRef={guestSurfaceRef}
              browserOverlayViewport={viewport}
              worktreeId="wt-1"
              currentUrl="https://example.com/app"
              toolSwitch={toolSwitch}
              canPickElements
              isActive
            />
          </div>
        </TooltipProvider>
      )
    }

    const view = render(<Harness />)

    act(() => {
      latestApi!.startAnnotate()
    })
    await waitFor(() => expect(waiters).toHaveLength(1))

    // Pick two elements additively and open the pending annotation card (anchor is `second`).
    act(() => {
      waiters.shift()!({ opId: 'op-1', kind: 'selected', payload: first, additive: true })
    })
    await waitFor(() => expect(waiters).toHaveLength(1))
    act(() => {
      waiters.shift()!({ opId: 'op-2', kind: 'selected', payload: second, additive: true })
    })
    await waitFor(() => expect(waiters).toHaveLength(1))
    act(() => {
      latestApi!.openPending()
    })

    const textarea = await view.findByRole('textbox')
    fireEvent.change(textarea, { target: { value: 'Keep this note and image' } })
    fireEvent.click(view.getByRole('radio', { name: /question/i }))

    // Paste an image into the composer textarea.
    const imageFile = new File(['png-bytes'], 'clip.png', { type: 'image/png' })
    const clipboardData = {
      getData: () => '',
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => imageFile }],
      files: [imageFile]
    }
    const findSubmitButton = () =>
      view.getByRole('button', {
        name: (label) => /^add\b/i.test(label) && !/another element/i.test(label)
      })
    fireEvent.paste(textarea, { clipboardData })
    await waitFor(() => expect(findSubmitButton().hasAttribute('disabled')).toBe(false))

    // Concurrent navigate calls stay single-flight while one is pending.
    act(() => {
      latestApi!.navigateUp()
      latestApi!.navigateUp()
    })
    expect(pendingNavResolvers).toHaveLength(1)

    const readTextareaValue = (element: HTMLElement): string => {
      expect(element).toBeInstanceOf(HTMLTextAreaElement)
      return element instanceof HTMLTextAreaElement ? element.value : ''
    }

    // Retarget anchor `second` -> `parent`: card must NOT remount or lose comment/intent/image.
    act(() => {
      pendingNavResolvers.shift()!({ ok: true, payload: parent })
    })
    await waitFor(() => expect(view.getByText('Hero')).toBeTruthy())
    expect(readTextareaValue(view.getByRole('textbox'))).toBe('Keep this note and image')
    expect(view.getByRole('radio', { name: /question/i }).getAttribute('data-state')).toBe('on')

    // Remove the anchor chip (`parent`, index 1) so `first` becomes the new anchor.
    fireEvent.click(view.getByRole('button', { name: /remove element 2/i }))
    await waitFor(() => expect(view.queryByText('Hero')).toBeNull())
    expect(readTextareaValue(view.getByRole('textbox'))).toBe('Keep this note and image')
    expect(view.getByRole('radio', { name: /question/i }).getAttribute('data-state')).toBe('on')

    // Submit the annotation and verify the pasted image survived both transitions.
    fireEvent.click(findSubmitButton())
    expect(addedAnnotations).toHaveLength(1)
    expect(addedAnnotations[0].payload.target.selector).toBe('button.primary')
    expect(addedAnnotations[0].comment).toBe('Keep this note and image')
    expect(addedAnnotations[0].intent).toBe('question')
    expect(addedAnnotations[0].imagePaths).toEqual([savedImagePath])

    // Re-picking the replaced element `second` must NOT resurrect an orphaned draft.
    await waitFor(() => expect(waiters.length).toBeGreaterThanOrEqual(1))
    act(() => {
      waiters.pop()!({ opId: 'op-reopen', kind: 'selected', payload: second })
    })
    const reopenedTextarea = await view.findByRole('textbox')
    expect(readTextareaValue(reopenedTextarea)).toBe('')
  })
})
