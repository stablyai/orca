// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComposingKeyboardProxy } from '@/lib/text-input/ime/composing-keyboard-proxy'
import { useMarkupKeyboardShortcuts } from '../annotate/drawing/useMarkupKeyboardShortcuts'
import { isEditableFocus } from '../annotate/palette/palette-focus-and-fit'
import { useAnnotateKeyPage } from '../annotate/palette/use-annotate-key-page'
import { RemoteBrowserInputQueue } from './remote-browser-input-queue'
import { createHarness } from './remote-browser-stream-lifecycle-test-harness'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser/workspaces/browser-workspace-types'

const rpcCalls = vi.hoisted((): { method: string; params: Record<string, unknown> }[] => [])
const grabSetModeBehavior = vi.hoisted((): { failEnable: boolean } => ({ failEnable: false }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (
    _target: unknown,
    method: string,
    params: Record<string, unknown>,
    options?: { signal?: AbortSignal }
  ) => {
    rpcCalls.push({ method, params })
    if (method === 'browser.grab.setMode') {
      if (params.enabled === true && grabSetModeBehavior.failEnable) {
        return Promise.resolve({ ok: false, reason: 'injection-failed' })
      }
      return Promise.resolve(
        params.enabled === false
          ? { ok: true, clean: true, cleanFrameMark: 1 }
          : { ok: true, clean: false }
      )
    }
    if (method === 'browser.grab.await') {
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true
        })
      })
    }
    if (method === 'browser.grab.cancel') {
      return Promise.resolve({ cancelled: true })
    }
    if (method === 'browser.grab.viewportBridge') {
      return Promise.resolve({ applied: true })
    }
    return Promise.resolve(null)
  }
}))

vi.mock('./use-remote-browser-guest-document-watch', () => ({
  useRemoteBrowserGuestDocumentWatch: () => {}
}))

vi.mock('../annotate/capture/markup-base-image', () => ({
  captureMarkupBaseImage: vi.fn(async () => ({
    dataUrl: 'data:image/png;base64,STREAMED',
    width: 640,
    height: 480
  })),
  flattenCapturedPage: async (capture: unknown) => capture
}))

const mockStoreState = {
  keybindings: {},
  recordFeatureInteraction: () => {},
  addBrowserPageAnnotation: () => {},
  browserAnnotationsByPageId: {},
  browserAnnotationMarkerIdsByPageId: {},
  invalidateBrowserPageAnnotationGeometry: () => {},
  clearBrowserPageAnnotations: () => {},
  deleteBrowserPageAnnotation: () => {},
  updateBrowserPageAnnotation: () => {},
  closeAgentSendPopoverTargetMode: () => {},
  activeGroupIdByWorktree: {}
}

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (select: (state: typeof mockStoreState) => unknown) => select(mockStoreState),
    { getState: () => mockStoreState }
  )
}))

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign(
    (select: (state: typeof mockStoreState) => unknown) => select(mockStoreState),
    { getState: () => mockStoreState }
  )
}))

vi.mock('sonner', () => ({
  toast: Object.assign(() => 'toast', { error: () => 'error', dismiss: () => {} })
}))

const { useRemoteBrowserPageAnnotate } = await import('./use-remote-browser-page-annotate')
const { useRemoteBrowserPageKeyboard } = await import('./use-remote-browser-page-keyboard')

const localCaptureCleanPage = vi.fn(async () => ({
  dataUrl: 'data:image/png;base64,LOCAL',
  width: 640,
  height: 480
}))

const TAB: BrowserPageState = {
  id: 'remote-tab-1',
  workspaceId: 'ws-1',
  worktreeId: 'wt-1',
  url: 'https://example.test/app',
  title: 'Example',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  faviconUrl: null,
  createdAt: 1
}

beforeEach(() => {
  rpcCalls.length = 0
  grabSetModeBehavior.failEnable = false
  localCaptureCleanPage.mockClear()
  Object.defineProperty(Element.prototype, 'checkVisibility', {
    configurable: true,
    value: () => true
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      browser: {
        captureCleanPage: localCaptureCleanPage,
        setGrabMode: vi.fn(async () => ({ ok: false, reason: 'not-ready' })),
        cancelGrab: vi.fn(async () => false),
        onGuestEscape: () => () => {},
        onGrabModeToggle: () => () => {},
        onGrabActionShortcut: () => () => {}
      },
      ui: {
        writeClipboardText: async () => {},
        writeClipboardImage: async () => {}
      }
    }
  })
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

function makeStreamedPageEnv() {
  const { lifecycle } = createHarness()
  lifecycle.tokens.setRemotePage('remote-page-1')
  const inputQueue = new RemoteBrowserInputQueue()
  const image = document.createElement('img')
  image.getBoundingClientRect = () => new DOMRect(0, 0, 640, 480)
  const viewport = document.createElement('div')
  viewport.append(image)
  document.body.append(viewport)
  return {
    lifecycle,
    inputQueue,
    imageRef: { current: image },
    remoteViewportRef: { current: viewport },
    runtimeTarget: () => ({ kind: 'environment' as const, environmentId: 'env-1' })
  }
}

const INITIAL_FRAME: { frameUrl: string | null } = { frameUrl: 'blob:frame-1' }

describe('useRemoteBrowserPageAnnotate palette and Draw state machine', () => {
  it('switches Grab -> Annotate -> Draw using remote teardown and streamed frame capture, never local IPC', async () => {
    const env = makeStreamedPageEnv()
    const { result } = renderHook(
      ({ frameUrl }: { frameUrl: string | null }) =>
        useRemoteBrowserPageAnnotate({
          browserTab: TAB,
          workspaceId: 'ws-1',
          worktreeId: 'wt-1',
          isActive: true,
          chromeShortcutScope: 'focused',
          busy: false,
          frameUrl,
          frameCleanMark: 1,
          stagedPage: false,
          grabSupported: true,
          grabNavigateSupported: true,
          imageRef: env.imageRef,
          remoteViewportRef: env.remoteViewportRef,
          markupPortalContainer: env.remoteViewportRef.current,
          runtimeEnvironmentId: 'env-1',
          remotePageId: 'remote-page-1',
          runtimeTarget: env.runtimeTarget,
          runtimeWorktree: 'wt-1',
          lifecycle: env.lifecycle,
          inputQueue: env.inputQueue
        }),
      { initialProps: INITIAL_FRAME }
    )

    // Left-click toolbar Annotate starts Grab copy and wires toolSwitch into overlays.
    act(() => {
      result.current.annotateTools.tools.onStartIntent('copy')
    })
    await waitFor(() =>
      expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBe('copy')
    )
    expect(result.current.annotateOverlays.props.showPaletteKeyHints).toBe(true)

    // Switch mid-mode to Annotate via the palette toolSwitch.
    act(() => {
      result.current.annotateOverlays.props.toolSwitch?.selectTool('annotate')
    })
    await waitFor(() =>
      expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBe('annotate')
    )

    // Switch mid-mode to Draw: tears down remote grab via RPC and snapshots the streamed <img>.
    rpcCalls.length = 0
    act(() => {
      result.current.annotateOverlays.props.toolSwitch?.selectTool('draw')
    })
    await waitFor(() => expect(result.current.markup.state).toBe('drawing'))
    expect(result.current.markup.baseImage?.dataUrl).toBe('data:image/png;base64,STREAMED')
    expect(localCaptureCleanPage).not.toHaveBeenCalled()
    expect(
      rpcCalls.some((c) => c.method === 'browser.grab.setMode' && c.params.enabled === false)
    ).toBe(true)

    // Exiting Draw leaves the mode cleanly.
    act(() => {
      result.current.annotateOverlays.props.toolSwitch?.exit()
    })
    expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBeNull()
    expect(result.current.markup.isActive).toBe(false)
  })

  it('ignores a late grab-chord reply once Draw is pending or active', async () => {
    const env = makeStreamedPageEnv()
    const { result, rerender } = renderHook(
      ({ loading }: { loading: boolean }) =>
        useRemoteBrowserPageAnnotate({
          browserTab: { ...TAB, loading },
          workspaceId: 'ws-1',
          worktreeId: 'wt-1',
          isActive: true,
          chromeShortcutScope: 'focused',
          busy: false,
          frameUrl: 'blob:frame-1',
          frameCleanMark: 1,
          stagedPage: false,
          grabSupported: true,
          grabNavigateSupported: true,
          imageRef: env.imageRef,
          remoteViewportRef: env.remoteViewportRef,
          markupPortalContainer: env.remoteViewportRef.current,
          runtimeEnvironmentId: 'env-1',
          remotePageId: 'remote-page-1',
          runtimeTarget: env.runtimeTarget,
          runtimeWorktree: 'wt-1',
          lifecycle: env.lifecycle,
          inputQueue: env.inputQueue
        }),
      { initialProps: { loading: true } }
    )

    // Capture the callback before Draw begins (as an in-flight browser.eval clipboard command does).
    const capturedOnGrab = result.current.onGrab

    act(() => {
      result.current.annotateOverlays.props.toolSwitch?.selectTool('draw')
    })
    expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBe('draw')
    expect(result.current.markup.isActive).toBe(false)

    // Late grab reply while Draw is still pending must not cancel Draw.
    act(() => {
      capturedOnGrab()
    })
    expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBe('draw')

    // Once the page finishes loading, pending Draw activates and a late grab reply still leaves it intact.
    rerender({ loading: false })
    await waitFor(() => expect(result.current.markup.state).toBe('drawing'))

    act(() => {
      capturedOnGrab()
    })
    expect(result.current.markup.isActive).toBe(true)
    expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBe('draw')
  })

  it('allows switching to Draw and exiting cleanly when remote Grab fails to inject, and cancels on disconnect', async () => {
    grabSetModeBehavior.failEnable = true
    const env = makeStreamedPageEnv()
    const { result, rerender } = renderHook(
      ({ frameUrl }: { frameUrl: string | null }) =>
        useRemoteBrowserPageAnnotate({
          browserTab: TAB,
          workspaceId: 'ws-1',
          worktreeId: 'wt-1',
          isActive: true,
          chromeShortcutScope: 'focused',
          busy: false,
          frameUrl,
          frameCleanMark: 1,
          stagedPage: false,
          grabSupported: true,
          grabNavigateSupported: true,
          imageRef: env.imageRef,
          remoteViewportRef: env.remoteViewportRef,
          markupPortalContainer: env.remoteViewportRef.current,
          runtimeEnvironmentId: 'env-1',
          remotePageId: 'remote-page-1',
          runtimeTarget: env.runtimeTarget,
          runtimeWorktree: 'wt-1',
          lifecycle: env.lifecycle,
          inputQueue: env.inputQueue
        }),
      { initialProps: INITIAL_FRAME }
    )

    act(() => {
      result.current.annotateTools.tools.onStartIntent('copy')
    })
    await waitFor(() => expect(result.current.annotateOverlays.props.grab.state).toBe('error'))

    // Even after Grab injection fails, switching to Draw succeeds without remote teardown RPC.
    rpcCalls.length = 0
    act(() => {
      result.current.annotateOverlays.props.toolSwitch?.selectTool('draw')
    })
    await waitFor(() => expect(result.current.markup.state).toBe('drawing'))
    expect(rpcCalls.some((c) => c.method === 'browser.grab.setMode')).toBe(false)

    // Stream disconnect clears the active Draw session so no stuck palette remains.
    rerender({ frameUrl: null })
    await waitFor(() => expect(result.current.markup.isActive).toBe(false))
    expect(result.current.annotateOverlays.props.toolSwitch?.activeTool).toBeNull()
  })
})

describe('streamed page keyboard proxy with annotate palette shortcuts', () => {
  it('intercepts A/G/D (including repeats) and Esc while palette is open without forwarding to remote host, and releases on exit', async () => {
    const { lifecycle } = createHarness()
    lifecycle.tokens.setRemotePage('remote-page-1')
    const inputQueue = new RemoteBrowserInputQueue()
    const runtimeTarget = () => ({ kind: 'environment' as const, environmentId: 'env-1' })

    let latestTool: string | null = null
    let startCopy: () => void = () => {}

    function StreamedHarness() {
      const viewportRef = useRef<HTMLDivElement | null>(null)
      const imageRef = useRef<HTMLImageElement | null>(null)
      const annotate = useRemoteBrowserPageAnnotate({
        browserTab: TAB,
        workspaceId: 'ws-1',
        worktreeId: 'wt-1',
        isActive: true,
        chromeShortcutScope: 'focused',
        busy: false,
        frameUrl: 'blob:frame-1',
        frameCleanMark: 1,
        stagedPage: false,
        grabSupported: true,
        grabNavigateSupported: true,
        imageRef,
        remoteViewportRef: viewportRef,
        markupPortalContainer: null,
        runtimeEnvironmentId: 'env-1',
        remotePageId: 'remote-page-1',
        runtimeTarget,
        runtimeWorktree: 'wt-1',
        lifecycle,
        inputQueue
      })
      const toolSwitch = annotate.annotateOverlays.props.toolSwitch
      latestTool = toolSwitch?.activeTool ?? null
      startCopy = () => annotate.annotateTools.tools.onStartIntent('copy')
      useAnnotateKeyPage({
        pageId: TAB.id,
        containerRef: viewportRef,
        paletteToolActive: latestTool !== null,
        grabActive: annotate.annotateOverlays.props.grab.state !== 'idle',
        markupActive: annotate.markup.isActive
      })
      const keyboard = useRemoteBrowserPageKeyboard({
        pickerAvailable: true,
        runtimeTarget,
        lifecycle,
        runtimeWorktree: 'wt-1',
        enqueueRemoteInput: (op) => inputQueue.enqueue(op),
        createRemoteOperationToken: (pageId) => lifecycle.tokens.createOperationToken(pageId),
        isCurrentRemoteOperationToken: (token) => lifecycle.tokens.isCurrent(token),
        closeMissingRemotePage: vi.fn(),
        scheduleRemoteTabInfoRefresh: vi.fn(),
        setPaneNotice: vi.fn(),
        closeSelectPopupForPageInput: vi.fn(),
        readSelectPopupAfterKey: vi.fn()
      })
      return (
        <div ref={viewportRef} data-browser-annotate-page={TAB.id}>
          <img ref={imageRef} alt="frame" />
          <ComposingKeyboardProxy
            data-browser-keyboard-proxy=""
            aria-label="Remote browser"
            onKeyDown={keyboard.handleRemoteScreenshotKeyDown}
            onPaste={keyboard.handleRemoteScreenshotPaste}
            onInput={keyboard.handleRemoteKeyboardProxyText}
          />
        </div>
      )
    }

    const { getByLabelText } = render(<StreamedHarness />)
    const proxy = getByLabelText('Remote browser')
    expect(isEditableFocus(proxy)).toBe(false)

    act(() => startCopy())
    await waitFor(() => expect(latestTool).toBe('copy'))
    rpcCalls.length = 0

    // With focus on ComposingKeyboardProxy, pressing A (and held repeat) switches to Annotate without forwarding keypresses.
    act(() => {
      proxy.focus()
      fireEvent.keyDown(proxy, { key: 'a', code: 'KeyA' })
      fireEvent.keyDown(proxy, { key: 'a', code: 'KeyA', repeat: true })
    })
    await waitFor(() => expect(latestTool).toBe('annotate'))
    expect(rpcCalls.filter((c) => c.method === 'browser.keypress')).toEqual([])

    // Pressing Esc exits the mode without forwarding Escape to the remote host.
    act(() => {
      fireEvent.keyDown(proxy, { key: 'Escape', code: 'Escape' })
    })
    await waitFor(() => expect(latestTool).toBeNull())
    expect(rpcCalls.filter((c) => c.method === 'browser.keypress')).toEqual([])

    // Once exited, pressing 'a' forwards normally to the remote page again.
    act(() => {
      fireEvent.keyDown(proxy, { key: 'a', code: 'KeyA' })
    })
    await waitFor(() =>
      expect(rpcCalls.some((c) => c.method === 'browser.keypress' && c.params.key === 'a')).toBe(
        true
      )
    )
  })

  it('intercepts Draw Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z before ComposingKeyboardProxy forwards them remotely', async () => {
    const { lifecycle } = createHarness()
    lifecycle.tokens.setRemotePage('remote-page-1')
    const inputQueue = new RemoteBrowserInputQueue()
    const runtimeTarget = () => ({ kind: 'environment' as const, environmentId: 'env-1' })
    const undo = vi.fn()
    const redo = vi.fn()
    const onCancel = vi.fn()
    const isMac = navigator.userAgent.includes('Mac')
    const modInit = isMac ? { metaKey: true } : { ctrlKey: true }

    function DrawShortcutsHarness({ drawOpen }: { drawOpen: boolean }) {
      const viewportRef = useRef<HTMLDivElement | null>(null)
      useAnnotateKeyPage({
        pageId: TAB.id,
        containerRef: viewportRef,
        paletteToolActive: drawOpen,
        grabActive: false,
        markupActive: drawOpen
      })
      const keyboard = useRemoteBrowserPageKeyboard({
        pickerAvailable: true,
        runtimeTarget,
        lifecycle,
        runtimeWorktree: 'wt-1',
        enqueueRemoteInput: (op) => inputQueue.enqueue(op),
        createRemoteOperationToken: (pageId) => lifecycle.tokens.createOperationToken(pageId),
        isCurrentRemoteOperationToken: (token) => lifecycle.tokens.isCurrent(token),
        closeMissingRemotePage: vi.fn(),
        scheduleRemoteTabInfoRefresh: vi.fn(),
        setPaneNotice: vi.fn(),
        closeSelectPopupForPageInput: vi.fn(),
        readSelectPopupAfterKey: vi.fn()
      })
      return (
        <div ref={viewportRef} data-browser-annotate-page={TAB.id}>
          {drawOpen ? <DrawShortcutOwner undo={undo} redo={redo} onCancel={onCancel} /> : null}
          <ComposingKeyboardProxy
            data-browser-keyboard-proxy=""
            aria-label="Remote browser"
            onKeyDown={keyboard.handleRemoteScreenshotKeyDown}
            onPaste={keyboard.handleRemoteScreenshotPaste}
            onInput={keyboard.handleRemoteKeyboardProxyText}
          />
        </div>
      )
    }

    function DrawShortcutOwner(props: {
      undo: () => void
      redo: () => void
      onCancel: () => void
    }) {
      useMarkupKeyboardShortcuts({
        pendingText: null,
        setPendingText: () => {},
        undo: props.undo,
        redo: props.redo,
        onCancel: props.onCancel,
        ownerPageId: TAB.id
      })
      return null
    }

    const { getByLabelText, rerender } = render(<DrawShortcutsHarness drawOpen />)
    const proxy = getByLabelText('Remote browser')
    rpcCalls.length = 0

    act(() => {
      proxy.focus()
      fireEvent.keyDown(proxy, { key: 'z', code: 'KeyZ', ...modInit })
      fireEvent.keyDown(proxy, { key: 'z', code: 'KeyZ', shiftKey: true, ...modInit })
      fireEvent.keyDown(proxy, { key: 'Escape', code: 'Escape' })
    })

    expect(undo).toHaveBeenCalledTimes(1)
    expect(redo).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(rpcCalls.filter((c) => c.method === 'browser.keypress')).toEqual([])

    // Once Draw closes, Cmd/Ctrl+Z forwards to the remote page again.
    rerender(<DrawShortcutsHarness drawOpen={false} />)
    act(() => {
      fireEvent.keyDown(proxy, { key: 'z', code: 'KeyZ', ...modInit })
    })
    await waitFor(() =>
      expect(
        rpcCalls.some(
          (c) =>
            c.method === 'browser.keypress' && c.params.key === (isMac ? 'Meta+z' : 'Control+z')
        )
      ).toBe(true)
    )
    expect(undo).toHaveBeenCalledTimes(1)
  })
})
