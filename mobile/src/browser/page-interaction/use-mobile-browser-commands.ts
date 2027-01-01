import { useCallback, useEffect, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import {
  sendMobileFallbackPointerClick,
  sendMobileKeypressWithClipboard,
  useMobileBrowserClipboard
} from './mobile-browser-streamed-clipboard'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import type { BrowserScreencastFrameMetadata } from '../screencast/browser-screencast-protocol'
import {
  browserDialogAccept,
  browserDialogDismiss,
  browserInsertText,
  browserPointerClick
} from './mobile-browser-command-operations'
import type {
  BrowserPageCommandSend,
  BrowserPageParams,
  RefusesBrowserInput
} from './use-mobile-browser-request'
import {
  computeBrowserTouchClickRadiusCss,
  mapScreenToBrowserPoint,
  type BrowserPoint,
  type BrowserTouchLayout,
  type BrowserZoomState
} from './browser-touch-geometry'
import type { BrowserDialogState } from '../screencast/mobile-browser-stream-events'
import { useMobileBrowserWheelQueue } from './use-mobile-browser-wheel-queue'
import { useMobileBrowserPageInputQueue } from './use-mobile-browser-page-input-queue'
import { failToast } from '../../components/feedback/fail-toast'

const TOUCH_CLICK_RADIUS_DIP = 14
type SendBrowserRequest = (
  send: BrowserPageCommandSend,
  options?: { showBusy?: boolean; suppressError?: boolean; timeoutMs?: number }
) => Promise<unknown | null>

type MobileBrowserCommandArgs = {
  client: RpcClient | null
  frameMetadataRef: { current: BrowserScreencastFrameMetadata | null }
  isAppActive?: () => boolean
  layoutRef: { current: BrowserTouchLayout | null }
  onToast: (message: string, durationMs?: number) => void
  pageParams: () => BrowserPageParams | null
  refusesInput: RefusesBrowserInput
  sendBrowserRequest: SendBrowserRequest
  setDialog: Dispatch<SetStateAction<BrowserDialogState | null>>
  setError: Dispatch<SetStateAction<string | null>>
  zoomRef: { current: BrowserZoomState }
}

export function useMobileBrowserCommands(args: MobileBrowserCommandArgs) {
  const {
    client,
    frameMetadataRef,
    isAppActive,
    layoutRef,
    onToast,
    pageParams,
    refusesInput,
    sendBrowserRequest,
    setDialog,
    setError,
    zoomRef
  } = args

  const writeClipboard = useMobileBrowserClipboard(onToast, isAppActive)
  const dialogAnswerTokenRef = useRef(0)
  const { commandGenerationRef, commandsMountedRef, sendWheel, retireWheels } =
    useMobileBrowserWheelQueue({
      client,
      frameMetadataRef,
      layoutRef,
      pageParams,
      refusesInput,
      setError,
      zoomRef
    })
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Resolves false only when the page definitely never got the press; a timed-out tap may have landed.
  const clickPage = useCallback(
    async (point: BrowserPoint, button: 'left' | 'right'): Promise<boolean> => {
      const base = pageParams()
      if (!commandsMountedRef.current || !client || !base) {
        return false
      }
      retireWheels()
      const generation = commandGenerationRef.current
      try {
        const result = browserPointerClick.interpret(
          await browserPointerClick.request(
            client,
            {
              ...base,
              x: point.x,
              y: point.y,
              button,
              // This phone shows a tap's picker refusal instead of replaying the tap; old hosts strip it.
              fileChooserRefusal: 1,
              ...(button === 'left'
                ? {
                    captureClipboard: true,
                    radius: computeBrowserTouchClickRadiusCss(
                      layoutRef.current,
                      frameMetadataRef.current,
                      zoomRef.current,
                      TOUCH_CLICK_RADIUS_DIP
                    )
                  }
                : {})
            },
            { timeoutMs: 5_000 }
          )
        )
        if (generation === commandGenerationRef.current) {
          if (button === 'left') {
            await writeClipboard(result)
          }
          setError(null)
        }
        return true
      } catch (error) {
        // The click landed and opened a file picker the host closed; replaying would open it again.
        if (isFileChooserRefusal(error)) {
          failToast(onToast, error.message, 3000)
          return true
        }
        // Why: a timed-out click may still run on the host.
        if (isRpcDeliveryUnknown(error)) {
          return true
        }
        if (generation !== commandGenerationRef.current) {
          return false
        }
      }
      let mayHavePressed = false
      try {
        retireWheels()
        const isCurrent = () => generation === commandGenerationRef.current
        if (
          await sendMobileFallbackPointerClick(
            client,
            base,
            point,
            button,
            isCurrent,
            writeClipboard,
            () => {
              mayHavePressed = true
            }
          )
        ) {
          setError(null)
        }
      } catch (error) {
        if (isFileChooserRefusal(error)) {
          failToast(onToast, error.message, 3000)
          return true
        }
        // Other pointer failures race navigation; keep stream and surface actionable failures through navigation/stream paths.
      }
      return mayHavePressed
    },
    [client, onToast, pageParams, retireWheels, writeClipboard]
  )

  const mapTouchPoint = useCallback(
    (
      locationX: number,
      locationY: number,
      options?: { clampToFrame?: boolean }
    ): BrowserPoint | null => {
      return mapScreenToBrowserPoint(
        locationX,
        locationY,
        layoutRef.current,
        frameMetadataRef.current,
        zoomRef.current,
        options
      )
    },
    []
  )

  // Typing is live, so a failure says so once and the caller stops typing out of place.
  const reportTypingFailure = useCallback(
    (unconfirmed: boolean) => {
      if (!mountedRef.current) {
        return
      }
      failToast(
        onToast,
        unconfirmed
          ? translate(
              'browser.useBrowserCommands.deliveryUnconfirmed',
              'Delivery unconfirmed — check page before retrying'
            )
          : translate('browser.useBrowserCommands.typingFailed', "Typing didn't reach the page")
      )
    },
    [onToast]
  )

  const sendText = useCallback(
    async (text: string): Promise<boolean> => {
      let unconfirmed = false
      const result = await sendBrowserRequest(
        async (rpc, page, options) => {
          try {
            browserInsertText.interpret(
              await browserInsertText.request(rpc, { ...page, text }, options)
            )
            return true
          } catch (error) {
            unconfirmed = isRpcDeliveryUnknown(error)
            throw error
          }
        },
        { suppressError: true }
      )
      if (result === null) {
        reportTypingFailure(unconfirmed)
        return false
      }
      return true
    },
    [reportTypingFailure, sendBrowserRequest]
  )

  const sendKeypress = useCallback(
    async (key: string): Promise<boolean> => {
      const generation = commandGenerationRef.current
      let unconfirmed = false
      let toasted = false
      const result = await sendBrowserRequest(
        async (rpc, page, options) => {
          try {
            const reply = await sendMobileKeypressWithClipboard(rpc, page, key, options)
            if (mountedRef.current && generation === commandGenerationRef.current) {
              await writeClipboard(reply)
            }
            return true
          } catch (error) {
            if (isFileChooserRefusal(error)) {
              toasted = true
              failToast(onToast, error.message, 3000)
            }
            unconfirmed = isRpcDeliveryUnknown(error)
            throw error
          }
        },
        { suppressError: true }
      )
      if (result === null) {
        if (!toasted) {
          reportTypingFailure(unconfirmed)
        }
        return false
      }
      return true
    },
    [onToast, reportTypingFailure, sendBrowserRequest, writeClipboard]
  )

  const pageInput = useMobileBrowserPageInputQueue({
    sendText,
    sendKeypress,
    refusesInput,
    mountedRef
  })

  const sendPointerClick = useCallback(
    (point: BrowserPoint, button: 'left' | 'right') => {
      // Typing can hold the tap in the queue while earlier wheels finish.
      retireWheels()
      return pageInput.queue([{ run: () => clickPage(point, button) }])
    },
    [clickPage, pageInput, retireWheels]
  )

  // Card represents page’s actual block; only host dialogClosed proves answer applied, not button press.
  const sendDialogCommand = useCallback(
    async (method: 'browser.dialogAccept' | 'browser.dialogDismiss', promptText?: string) => {
      // Token binds answer to current dialog and disables duplicate taps; stale replies cannot mutate next card.
      const token = (dialogAnswerTokenRef.current += 1)
      setDialog((current) =>
        current === null ? null : { ...current, error: undefined, pending: token }
      )
      const result = await sendBrowserRequest(
        async (rpc, page, options) =>
          method === 'browser.dialogAccept'
            ? browserDialogAccept.interpret(
                await browserDialogAccept.request(
                  rpc,
                  promptText === undefined ? page : { ...page, text: promptText },
                  options
                )
              )
            : browserDialogDismiss.interpret(
                await browserDialogDismiss.request(rpc, page, options)
              ),
        { suppressError: true, timeoutMs: 5_000 }
      )
      const error = translate(
        'browser.useBrowserCommands.dialogAnswerFailed',
        'That answer did not reach the page.'
      )
      // Refusal/timeout leaves page blocked, so retain card with error explanation.
      setDialog((current) =>
        current === null || current.pending !== token
          ? current
          : {
              ...current,
              pending: undefined,
              ...(result === null ? { error } : {})
            }
      )
    },
    [sendBrowserRequest]
  )
  return {
    mapTouchPoint,
    pageInput,
    sendDialogCommand,
    sendPointerClick,
    sendWheel,
    retireWheels
  }
}

/** The host's sentence for a file picker it refused to open from a remote view. */
function isFileChooserRefusal(error: unknown): error is RpcRefusedError {
  return error instanceof RpcRefusedError && error.code === 'browser_file_chooser_opened'
}
