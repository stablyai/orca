import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  isRemoteBrowserInputOpenedDialogError,
  isRemoteBrowserPageMissingError
} from './remote-browser-stream-errors'
import { useRemoteBrowserPageKeyboard } from './use-remote-browser-page-keyboard'
import type { BrowserPageEditCommand } from '../assemble-chrome/context-menu/browser-page-context-menu-items'
import { RemoteBrowserInputQueue } from './remote-browser-input-queue'
import type { RemoteBrowserHostMenuPress } from './remote-browser-host-context-menus'
import { useRemoteBrowserPageHover } from './use-remote-browser-page-hover'
import { useRemoteBrowserSelectPopup } from './remote-browser-select-popup'
import type {
  RemoteBrowserKeyboardProxyHandlers,
  RemoteBrowserPageInputParams
} from './remote-browser-page-input-params'
import {
  getRemoteBrowserMouseButton,
  mapRemoteBrowserClientPoint,
  readRemoteBrowserFrameGeometry
} from './remote-browser-page-input-model'
import {
  isMacControlClick,
  readRemoteBrowserMouseModifiers
} from './remote-browser-mouse-modifiers'
import {
  activateRemoteBrowserTouchKeyboard,
  focusRemoteBrowserOnPointerDown,
  useRemoteBrowserTouchTapTracker
} from './remote-browser-touch-keyboard-activation'

const MOUSE_RPC_OPTIONS = { timeoutMs: 15_000, suppressFeatureInteraction: true } as const

export function useRemoteBrowserPageInputQueue(): {
  inputQueue: RemoteBrowserInputQueue
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  clearPendingRemoteInput: () => void
  resetRemoteInputQueue: () => void
} {
  const [inputQueue] = useState(() => new RemoteBrowserInputQueue())
  const enqueueRemoteInput = useCallback(
    (operation: () => Promise<void>): Promise<void> => inputQueue.enqueue(operation),
    [inputQueue]
  )
  const clearPendingRemoteInput = useCallback((): void => inputQueue.clearLatest(), [inputQueue])
  const resetRemoteInputQueue = useCallback((): void => inputQueue.reset(), [inputQueue])
  return { inputQueue, enqueueRemoteInput, clearPendingRemoteInput, resetRemoteInputQueue }
}

export function useRemoteBrowserPageInput(input: RemoteBrowserPageInputParams): {
  getRemoteImagePoint: (event: {
    clientX: number
    clientY: number
  }) => { x: number; y: number } | null
  handleRemotePointerDown: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemotePointerUp: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemotePointerMove: (event: React.PointerEvent<HTMLImageElement>) => void
  attachKeyboardProxy: (node: HTMLTextAreaElement | null) => void
  keyboardProxyHandlers: RemoteBrowserKeyboardProxyHandlers
  runRemoteEditCommand: (command: BrowserPageEditCommand) => void
  selectPopupElement: React.JSX.Element | null
} {
  const {
    busy,
    pickerAvailable,
    pagePointerOwned,
    hostContextMenus,
    inputQueue,
    imageRef,
    keyboardProxyRef,
    remoteViewportRef,
    remoteCssViewportSizeRef,
    remoteViewportSizeRef,
    frameMetadata,
    runtimeTarget,
    lifecycle,
    runtimeWorktree,
    enqueueRemoteInput,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice
  } = input
  const {
    checkSelectListAfterPress,
    readSelectPopupAfterPress,
    readSelectPopupAfterKey,
    closeSelectPopupForPageInput,
    selectPopupElement
  } = useRemoteBrowserSelectPopup(input)
  const rightPressForwardedRef = useRef(false)
  const menuPressRef = useRef<RemoteBrowserHostMenuPress | null>(null)
  // macOS Control+click is a right press, through to its release.
  const controlClickRef = useRef(false)
  const touchTapTracker = useRemoteBrowserTouchTapTracker(remoteViewportRef, imageRef)
  const getRemoteImagePoint = useCallback(
    (event: { clientX: number; clientY: number }): { x: number; y: number } | null => {
      const image = imageRef.current
      if (!image || !remoteViewportRef.current) {
        return null
      }
      return mapRemoteBrowserClientPoint({
        clientX: event.clientX,
        clientY: event.clientY,
        ...readRemoteBrowserFrameGeometry(image, {
          cssViewportSize: remoteCssViewportSizeRef.current,
          requestedViewportSize: remoteViewportSizeRef.current,
          frameMetadata
        })
      })
    },
    [frameMetadata, imageRef, remoteCssViewportSizeRef, remoteViewportRef, remoteViewportSizeRef]
  )

  const reportRemoteMouseError = (
    error: unknown,
    operationToken: ReturnType<typeof createRemoteOperationToken>,
    pageId: string
  ): void => {
    if (!operationToken || !isCurrentRemoteOperationToken(operationToken)) {
      return
    }
    if (isRemoteBrowserPageMissingError(error)) {
      closeMissingRemotePage(pageId)
      return
    }
    if (isRemoteBrowserInputOpenedDialogError(error)) {
      return
    }
    setPaneNotice({
      kind: 'consequence',
      text: error instanceof Error ? error.message : 'Remote mouse input failed.'
    })
  }

  const handleRemotePointerDown = (event: React.PointerEvent<HTMLImageElement>): void => {
    if (busy) {
      return
    }
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const image = imageRef.current
    const operationToken = pageId ? createRemoteOperationToken(pageId) : null
    const point = getRemoteImagePoint(event)
    controlClickRef.current = isMacControlClick(event)
    const button = controlClickRef.current ? 'right' : getRemoteBrowserMouseButton(event.button)
    const pageMenuPress = button === 'right' && !pagePointerOwned
    // Older hosts open no page menus, so their right presses only open Orca's probed menu.
    if (pageMenuPress && !hostContextMenus.supported) {
      return
    }
    if (!target || !pageId || !image || !operationToken || !point || !button) {
      return
    }
    const menuPress = pageMenuPress
      ? hostContextMenus.notePress(event.clientX, event.clientY)
      : null
    menuPressRef.current = menuPress
    if (!menuPress) {
      hostContextMenus.clearPress()
    }
    if (button === 'right') {
      rightPressForwardedRef.current = true
    }
    const modifiers = readRemoteBrowserMouseModifiers(event, target)
    event.preventDefault()
    focusRemoteBrowserOnPointerDown(event.pointerType, keyboardProxyRef.current, image)
    touchTapTracker.onPointerDown(event, button)
    // Why: a release over the letterbox gutter or outside the pane must still send mouseUp, or
    // the host page keeps the button held.
    if (typeof image.setPointerCapture === 'function') {
      try {
        image.setPointerCapture(event.pointerId)
      } catch {
        // The pointer is already gone; its release will not arrive anywhere to capture.
      }
    }
    setPaneNotice(null)
    enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(operationToken)) {
        return
      }
      closeSelectPopupForPageInput()
      try {
        const params = { worktree: runtimeWorktree, page: pageId }
        await callRuntimeRpc(
          target,
          'browser.mouseMove',
          { ...params, ...point },
          MOUSE_RPC_OPTIONS
        )
        if (menuPress) {
          hostContextMenus.markPressSent(menuPress)
        }
        await callRuntimeRpc(
          target,
          'browser.mouseDown',
          { ...params, button, modifiers },
          MOUSE_RPC_OPTIONS
        )
        checkSelectListAfterPress({ target, pageId, operationToken, button })
      } catch (error) {
        reportRemoteMouseError(error, operationToken, pageId)
      }
    })
  }

  const handleRemotePointerUp = (event: React.PointerEvent<HTMLImageElement>): void => {
    const isTouchTap = touchTapTracker.onPointerUp(event)
    if (busy) {
      return
    }
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const operationToken = pageId ? createRemoteOperationToken(pageId) : null
    const point = getRemoteImagePoint(event)
    const controlClick = controlClickRef.current && event.button === 0
    controlClickRef.current = false
    const button = controlClick ? 'right' : getRemoteBrowserMouseButton(event.button)
    if (button === 'right' && !pagePointerOwned && !rightPressForwardedRef.current) {
      return
    }
    if (!target || !pageId || !operationToken || !point || !button) {
      return
    }
    const menuPress = button === 'right' && !pagePointerOwned ? menuPressRef.current : null
    if (button === 'right') {
      rightPressForwardedRef.current = false
    }
    const modifiers = readRemoteBrowserMouseModifiers(event, target)
    event.preventDefault()
    if (isTouchTap) {
      activateRemoteBrowserTouchKeyboard(keyboardProxyRef.current, imageRef.current)
    }
    setPaneNotice(null)
    enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(operationToken)) {
        return
      }
      try {
        const params = { worktree: runtimeWorktree, page: pageId }
        await callRuntimeRpc(
          target,
          'browser.mouseMove',
          { ...params, ...point },
          MOUSE_RPC_OPTIONS
        )
        // Windows hosts open the page menu on the release.
        if (menuPress) {
          hostContextMenus.markPressSent(menuPress)
        }
        await callRuntimeRpc(
          target,
          'browser.mouseUp',
          { ...params, button, modifiers },
          MOUSE_RPC_OPTIONS
        )
        scheduleRemoteTabInfoRefresh(operationToken, 250)
        await readSelectPopupAfterPress({ target, pageId, operationToken, button })
      } catch (error) {
        reportRemoteMouseError(error, operationToken, pageId)
      }
    })
  }

  const keyboard = useRemoteBrowserPageKeyboard({
    pickerAvailable,
    runtimeTarget,
    lifecycle,
    runtimeWorktree,
    keyboardProxyRef,
    enqueueRemoteInput,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice,
    closeSelectPopupForPageInput,
    readSelectPopupAfterKey
  })

  const forwardRemotePointerMove = useRemoteBrowserPageHover({
    busy,
    inputQueue,
    runtimeTarget,
    lifecycle,
    runtimeWorktree,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    getRemoteImagePoint
  })

  const handleRemotePointerMove = (event: React.PointerEvent<HTMLImageElement>): void => {
    if (!touchTapTracker.handleMoveEvent(event)) {
      forwardRemotePointerMove(event)
    }
  }

  return {
    getRemoteImagePoint,
    handleRemotePointerDown,
    handleRemotePointerUp,
    handleRemotePointerMove,
    attachKeyboardProxy: keyboard.attachKeyboardProxy,
    keyboardProxyHandlers: {
      onKeyDown: keyboard.handleRemoteScreenshotKeyDown,
      onKeyUp: keyboard.handleRemoteScreenshotKeyUp,
      onBlur: keyboard.handleRemoteScreenshotBlur,
      onPaste: keyboard.handleRemoteScreenshotPaste,
      onText: keyboard.handleRemoteKeyboardProxyText
    },
    runRemoteEditCommand: keyboard.runRemoteEditCommand,
    selectPopupElement
  }
}
