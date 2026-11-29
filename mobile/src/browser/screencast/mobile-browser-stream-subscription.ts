import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { translate } from '../../i18n/mobile-i18n'
import type { createBrowserFramePacer } from './browser-frame-pacer'
import { readScreencastReady } from './browser-screencast-protocol'
import type { MobileBrowserScreencastRequest } from './browser-screencast-request-parameters'
import { handleBrowserScreencastEvent, readScreencastEvent } from './mobile-browser-stream-events'

type StreamSubscription = Omit<
  Parameters<typeof handleBrowserScreencastEvent>[0],
  'clearStartupTimer' | 'event' | 'waitForDecodedFrame'
> & {
  client: RpcClient
  worktreeId: string
  pageId: string
  cacheKey: string | null
  streamRequest: MobileBrowserScreencastRequest
  framePacer: ReturnType<typeof createBrowserFramePacer>
  pagePromptsSupported: boolean
  handlePageEvent: (payload: unknown) => boolean
}

export function subscribeMobileBrowserStream(args: StreamSubscription): () => void {
  const {
    busyRef,
    cacheKey,
    client,
    framePacer,
    handlePageEvent,
    lastZoomResetUrlRef,
    pageId,
    pagePromptsSupported,
    resetBrowserZoomState,
    setAddressValue,
    setBusy,
    setDialog,
    setStreamStopped,
    streamRequest,
    worktreeId
  } = args
  // The subscription stays open after the timeout, so a late first frame clears the notice.
  let active = true
  let timedOut = false
  let startupTimer: ReturnType<typeof setTimeout> | undefined
  const clearStartupTimer = (): void => clearTimeout(startupTimer)
  const waitForFirstFrame = (): void => {
    clearStartupTimer()
    timedOut = false
    busyRef.current = true
    setBusy(true)
    setStreamStopped(null)
    startupTimer = setTimeout(() => {
      if (!active) {
        return
      }
      timedOut = true
      busyRef.current = false
      setBusy(false)
      setStreamStopped(translate('browser.stream.timedOut', 'Browser stream timed out.'))
    }, 15_000)
  }
  waitForFirstFrame()
  const worktree = `id:${worktreeId}`
  // Set once `ready` echoes frameAck; hosts that strip the opt-in never get an ack.
  let readySubscriptionId: string | null = null
  let ackSubscriptionId: string | null = null
  const unsubscribe = client.subscribe(
    'browser.screencast',
    {
      worktree,
      page: pageId,
      ...streamRequest,
      frameAck: 1,
      ...(pagePromptsSupported ? { pagePrompts: 1 } : {}),
      downloads: 1
    },
    (payload) => {
      if (!active) {
        return
      }
      const event = readScreencastEvent(payload)
      const ready = readScreencastReady(payload)
      if (ready) {
        if (readySubscriptionId !== null && readySubscriptionId !== ready.subscriptionId) {
          framePacer.reset()
          if (streamRequest.hd === 1) {
            waitForFirstFrame()
          }
        }
        readySubscriptionId = ready.subscriptionId
        ackSubscriptionId = ready.frameAck === true ? ready.subscriptionId : null
      } else if (event?.type === 'end' || event?.type === 'error') {
        framePacer.reset()
        ackSubscriptionId = null
      }
      if (!event || handlePageEvent(payload)) {
        return
      }
      handleBrowserScreencastEvent({
        busyRef,
        clearStartupTimer,
        waitForDecodedFrame: streamRequest.hd === 1,
        event,
        lastZoomResetUrlRef,
        resetBrowserZoomState,
        setAddressValue,
        setBusy,
        setDialog,
        setStreamStopped
      })
    },
    {
      onBinaryFrame: (frame) => {
        if (!active) {
          return
        }
        const readyId = readySubscriptionId
        const subscriptionId = ackSubscriptionId
        const settleFrame = (displayed: boolean): void => {
          if (!active || readyId !== readySubscriptionId) {
            return
          }
          if (displayed) {
            clearStartupTimer()
            if (timedOut) {
              timedOut = false
              setStreamStopped(null)
            }
          }
          if (subscriptionId && subscriptionId === ackSubscriptionId) {
            void client
              .sendRequest('browser.screencast.ack', { worktree, subscriptionId, seq: frame.seq })
              .catch(() => {})
          }
        }
        if (cacheKey && ('url' in frame || streamRequest.hd === 1)) {
          framePacer.push(frame, cacheKey, settleFrame)
          return
        }
        settleFrame(true)
        if (cacheKey) {
          framePacer.push(frame, cacheKey)
        }
      }
    }
  )
  return () => {
    active = false
    clearStartupTimer()
    framePacer.reset()
    unsubscribe()
  }
}
