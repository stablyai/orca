import { useCallback, useRef, useState } from 'react'
import {
  isRemoteBrowserInputOpenedDialogError,
  isRemoteBrowserPageMissingError
} from './stream/remote-browser-stream-errors'
import { sendPositionedMouseButtonRpc } from './remote-browser-positioned-mouse'
import { useRemoteBrowserPageKeyboard } from './use-remote-browser-page-keyboard'
import type { BrowserPageEditCommand } from '../assemble-chrome/context-menu/browser-page-context-menu-items'
import { RemoteBrowserInputQueue } from './remote-browser-input-queue'
import type { RemoteBrowserHostMenuPress } from './remote-browser-host-context-menus'
import type { RemoteBrowserOperationToken } from './stream/remote-browser-stream-tokens'
import { useRemoteBrowserPageHover } from './use-remote-browser-page-hover'
import { useRemoteBrowserSelectPopup } from './remote-browser-select-popup'
import type {
  RemoteBrowserKeyboardProxyHandlers,
  RemoteBrowserPageInputParams
} from './remote-browser-page-input-params'
import {
  getRemoteBrowserMouseButton,
  mapRemoteBrowserClientPoint,
  readRemoteBrowserFrameGeometry,
  type RemoteBrowserRuntimeTarget,
  type RemoteBrowserImagePoint
} from './remote-browser-page-input-model'
import {
  isMacControlClick,
  readRemoteBrowserMouseModifiers
} from './remote-browser-mouse-modifiers'
import {
  activateRemoteBrowserTouchKeyboard,
  focusRemoteBrowserOnPointerDown,
  createRemoteBrowserTouchTapTracker,
  useRemoteBrowserTouchTapTracking
} from './remote-browser-touch-keyboard-activation'

type ForwardedPointerPress = {
  target: RemoteBrowserRuntimeTarget
  pageId: string
  worktree: string
  tabId: string
  sent: boolean
  button: NonNullable<ReturnType<typeof getRemoteBrowserMouseButton>>
  menuPress: RemoteBrowserHostMenuPress | null
}

const CANCELED_POINTER_RELEASE_POINT = { x: -1, y: -1 }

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
    onGrabToggle,
    onCopyPageUrl,
    pagePointerOwned,
    hostContextMenus,
    inputQueue,
    imageRef,
    keyboardProxyRef,
    remoteViewportRef,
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
  const keyboard = useRemoteBrowserPageKeyboard({
    pickerAvailable,
    onGrabToggle,
    onCopyPageUrl,
    runtimeTarget,
    lifecycle,
    runtimeWorktree,
    keyboardProxyRef,
    inputQueue,
    enqueueRemoteInput,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice,
    closeSelectPopupForPageInput,
    readSelectPopupAfterKey
  })
  const forwardedPressesRef = useRef(new Map<number, ForwardedPointerPress>())
  const [touchTapTracker] = useState(createRemoteBrowserTouchTapTracker)
  const getRemoteImagePoint = useRemoteImagePoint(input)

  const handleRemotePointerDown = (event: React.PointerEvent<HTMLImageElement>): void => {
    if (busy) {
      return
    }
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const image = imageRef.current
    const operationToken = pageId ? createRemoteOperationToken(pageId) : null
    const point = getRemoteImagePoint(event)
    // Store the mapped button so a macOS Control-click releases as right click.
    const button = isMacControlClick(event) ? 'right' : getRemoteBrowserMouseButton(event.button)
    const pageMenuPress = button === 'right' && !pagePointerOwned
    // Older hosts open no page menus, so their right presses only open Orca's probed menu.
    if (pageMenuPress && !hostContextMenus.supported) {
      return
    }
    if (!target || !pageId || !image || !operationToken || !point || !button) {
      return
    }
    touchTapTracker.onPointerDown(event, button)
    // The host has one pressed bit per button. A second finger must not take over the first drag.
    for (const [id, held] of forwardedPressesRef.current) {
      if (held.button === button && id !== event.pointerId) {
        if (currentPressToken(input, held)) {
          return
        }
        forwardedPressesRef.current.delete(id)
      }
    }
    const menuPress = pageMenuPress
      ? hostContextMenus.notePress(event.clientX, event.clientY)
      : null
    if (!menuPress) {
      hostContextMenus.clearPress()
    }
    const press = {
      target,
      pageId,
      worktree: runtimeWorktree,
      tabId: operationToken.tabId,
      sent: false,
      button,
      menuPress
    }
    forwardedPressesRef.current.set(event.pointerId, press)
    const modifiers = readRemoteBrowserMouseModifiers(event, target)
    event.preventDefault()
    focusRemoteBrowserOnPointerDown(event.pointerType, keyboardProxyRef.current, image)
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
        await sendPositionedMouseButtonRpc({
          target,
          method: 'browser.mouseDown',
          worktree: runtimeWorktree,
          pageId,
          point,
          button,
          modifiers,
          shouldWriteClipboard: () => isCurrentRemoteOperationToken(operationToken),
          onCopied: keyboard.onCopied,
          onBeforeButton: () => {
            press.sent = true
            if (menuPress) {
              hostContextMenus.markPressSent(menuPress)
            }
          }
        })
        checkSelectListAfterPress({ target, pageId, operationToken, button })
      } catch (error) {
        reportRemoteMouseError(input, error, operationToken)
      }
    })
  }

  const finishRemotePointer = (
    pointerId: number,
    event?: React.PointerEvent<HTMLImageElement>
  ): void => {
    const isTouchTap = event && touchTapTracker.onPointerUp(event)
    const press = forwardedPressesRef.current.get(pointerId)
    if (!press) {
      return
    }
    forwardedPressesRef.current.delete(pointerId)
    const { target, pageId, worktree, button, menuPress } = press
    const point =
      event && !busy && currentPressToken(input, press) ? getRemoteImagePoint(event) : null
    if (!point && menuPress) {
      hostContextMenus.clearPress(menuPress)
    }
    event?.preventDefault()
    if (point && isTouchTap) {
      activateRemoteBrowserTouchKeyboard(keyboardProxyRef.current, imageRef.current)
    }
    setPaneNotice(null)
    const modifiers = point && event ? readRemoteBrowserMouseModifiers(event, target) : undefined
    enqueueRemoteInput(async () => {
      const operationToken = currentPressToken(input, press)
      if (!press.sent || !operationToken) {
        return
      }
      try {
        await sendPositionedMouseButtonRpc({
          target,
          method: 'browser.mouseUp',
          worktree,
          pageId,
          // Use the host's off-page cancellation path.
          point: point ?? CANCELED_POINTER_RELEASE_POINT,
          button,
          modifiers,
          ...(point
            ? {
                shouldWriteClipboard: () => isCurrentRemoteOperationToken(operationToken),
                onCopied: keyboard.onCopied,
                // Windows hosts open the page menu on the release.
                onBeforeButton: menuPress
                  ? () => hostContextMenus.markPressSent(menuPress)
                  : undefined
              }
            : {})
        })
        if (point) {
          scheduleRemoteTabInfoRefresh(operationToken, 250)
          await readSelectPopupAfterPress({ target, pageId, operationToken, button })
        }
      } catch (error) {
        reportRemoteMouseError(input, error, operationToken)
      }
    })
  }

  useRemoteBrowserTouchTapTracking(touchTapTracker, remoteViewportRef, imageRef, (id) => {
    if (id !== undefined) {
      finishRemotePointer(id)
    } else {
      for (const pointerId of forwardedPressesRef.current.keys()) {
        finishRemotePointer(pointerId)
      }
    }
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
    if (forwardedPressesRef.current.size && !forwardedPressesRef.current.has(event.pointerId)) {
      return
    }
    if (event.type === 'pointerleave') {
      touchTapTracker.onPointerLeave(event)
    } else {
      touchTapTracker.onPointerMove(event)
    }
    forwardRemotePointerMove(event)
  }

  return {
    getRemoteImagePoint,
    handleRemotePointerDown,
    handleRemotePointerUp: (event) => finishRemotePointer(event.pointerId, event),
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

// A viewport restart can replace the stream's generation while the same page still holds a button.
function currentPressToken(
  { createRemoteOperationToken, isCurrentRemoteOperationToken }: RemoteBrowserPageInputParams,
  press: ForwardedPointerPress
): RemoteBrowserOperationToken | null {
  const token = createRemoteOperationToken(press.pageId)
  return token &&
    token.tabId === press.tabId &&
    token.environmentId === press.target.environmentId &&
    isCurrentRemoteOperationToken(token)
    ? token
    : null
}

function useRemoteImagePoint({
  imageRef,
  remoteViewportRef,
  remoteCssViewportSizeRef,
  remoteViewportSizeRef,
  frameMetadataRef
}: RemoteBrowserPageInputParams): (event: {
  clientX: number
  clientY: number
}) => RemoteBrowserImagePoint | null {
  return useCallback(
    (event) => {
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
          frameMetadata: frameMetadataRef.current
        })
      })
    },
    [frameMetadataRef, imageRef, remoteCssViewportSizeRef, remoteViewportRef, remoteViewportSizeRef]
  )
}

function reportRemoteMouseError(
  {
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    setPaneNotice
  }: RemoteBrowserPageInputParams,
  error: unknown,
  operationToken: RemoteBrowserOperationToken
): void {
  if (!isCurrentRemoteOperationToken(operationToken)) {
    return
  }
  if (isRemoteBrowserPageMissingError(error)) {
    closeMissingRemotePage(operationToken.remotePageId)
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
