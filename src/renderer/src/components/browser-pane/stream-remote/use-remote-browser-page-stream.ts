import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { BrowserTabInfo } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RemoteBrowserStreamLifecycle } from './stream/remote-browser-stream-lifecycle'
import {
  areRemoteViewportSizesNear,
  type RemoteBrowserStreamToken,
  type RemoteBrowserViewportSize
} from './stream/remote-browser-stream-tokens'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserViewportPreset } from '../../../../../shared/browser/guest-lifecycle/browser-viewport-presets'
import { useRemoteBrowserStreamActivation } from './stream/use-remote-browser-stream-activation'
import {
  createRemoteBrowserFrameDecodePacer,
  type RemoteBrowserFrameDecodePacer
} from './stream/remote-browser-frame-decode-pacer'
import type { RemoteBrowserFrameState } from './stream/use-remote-browser-frame-state'
import type {
  RemoteBrowserPaneNotice,
  RemoteBrowserRuntimeTarget,
  RemoteBrowserStreamBridge
} from './remote-browser-page-input-model'
import { RemoteBrowserCssViewportSync } from './remote-browser-css-viewport-sync'

export function useRemoteBrowserPageStream({
  activeRuntimeEnvironmentId,
  page,
  isActive,
  lifecycle,
  stagedPage,
  runtimeWorktree,
  runtimeTarget,
  remoteViewportRef,
  imageRef,
  remoteViewportSizeRef,
  remoteCssViewportSizeRef,
  remoteViewportTimerRef,
  frameState,
  streamBridgeRef,
  isActiveRef,
  applyTabInfo,
  clearStreamFrame,
  closeMissingRemotePage,
  clearPendingRemoteInput,
  setPaneNotice,
  setPaneBusy
}: {
  activeRuntimeEnvironmentId: string
  page: Pick<BrowserPage, 'id' | 'viewportPresetId'>
  isActive: boolean
  lifecycle: RemoteBrowserStreamLifecycle
  stagedPage: boolean
  runtimeWorktree: string
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  remoteViewportRef: React.RefObject<HTMLDivElement | null>
  imageRef: React.RefObject<HTMLImageElement | null>
  remoteViewportSizeRef: React.MutableRefObject<RemoteBrowserViewportSize | null>
  remoteCssViewportSizeRef: React.MutableRefObject<RemoteBrowserViewportSize | null>
  remoteViewportTimerRef: React.MutableRefObject<number | null>
  frameState: RemoteBrowserFrameState
  streamBridgeRef: React.MutableRefObject<RemoteBrowserStreamBridge>
  isActiveRef: React.RefObject<boolean>
  applyTabInfo: (tab: BrowserTabInfo) => void
  clearStreamFrame: () => void
  closeMissingRemotePage: (remotePageId?: string | null) => void
  clearPendingRemoteInput: () => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
  setPaneBusy: (busy: boolean) => void
}): {
  reconnectRemoteStream: () => void
  /** Re-reads the page's CSS viewport, which this pane's own zoom just changed. */
  resyncRemoteViewport: () => void
} {
  const { id: browserPageId } = page
  const viewportPresetId = page.viewportPresetId ?? null
  const [reopenNonce, setReopenNonce] = useState(0)
  const lastFrameDeviceSizeRef = useRef<string | null>(null)
  const decodePacerRef = useRef<RemoteBrowserFrameDecodePacer | null>(null)
  const runtimeTargetRef = useRef(runtimeTarget)
  const runtimeWorktreeRef = useRef(runtimeWorktree)
  const readRemoteViewportSizeRef = useRef<() => RemoteBrowserViewportSize | null>(() => null)
  const cssViewportSyncRef = useRef<RemoteBrowserCssViewportSync | null>(null)
  const getCssViewportSync = useCallback((): RemoteBrowserCssViewportSync => {
    if (!cssViewportSyncRef.current) {
      cssViewportSyncRef.current = new RemoteBrowserCssViewportSync({
        readTarget: () => runtimeTargetRef.current(),
        readWorktree: () => runtimeWorktreeRef.current,
        readViewportSize: () => readRemoteViewportSizeRef.current(),
        createOperationToken: (pageId) => lifecycle.tokens.createOperationToken(pageId),
        isCurrentOperationToken: (token) => lifecycle.tokens.isCurrent(token),
        evalCssViewport: (target, worktree, pageId) =>
          callRuntimeRpc(
            target,
            'browser.eval',
            {
              worktree,
              page: pageId,
              expression: 'JSON.stringify({ width: window.innerWidth, height: window.innerHeight })'
            },
            { timeoutMs: 15_000, suppressFeatureInteraction: true }
          ),
        setCssViewportSize: (size) => {
          remoteCssViewportSizeRef.current = size
        }
      })
    }
    return cssViewportSyncRef.current
  }, [lifecycle, remoteCssViewportSizeRef])

  const rememberRemoteViewportSize = useCallback(
    (next: RemoteBrowserViewportSize): RemoteBrowserViewportSize => {
      const prev = remoteViewportSizeRef.current
      if (prev && areRemoteViewportSizesNear(prev, next)) {
        return prev
      }
      remoteViewportSizeRef.current = next
      return next
    },
    [remoteViewportSizeRef]
  )

  const readCurrentRemoteViewportSize = useCallback((): RemoteBrowserViewportSize | null => {
    const element = remoteViewportRef.current
    if (!element) {
      return null
    }
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      return null
    }
    // A preset replaces the pane-fitted size, as it replaces a local page box's.
    const preset = getBrowserViewportPreset(viewportPresetId)
    if (preset) {
      const { width, height, deviceScaleFactor, mobile } = preset
      return { width, height, device: { deviceScaleFactor, mobile } }
    }
    return {
      width: Math.max(320, Math.round(rect.width)),
      height: Math.max(240, Math.round(rect.height))
    }
  }, [remoteViewportRef, viewportPresetId])

  const readRemoteViewportSize = useCallback((): RemoteBrowserViewportSize | null => {
    const next = readCurrentRemoteViewportSize()
    return next ? rememberRemoteViewportSize(next) : remoteViewportSizeRef.current
  }, [readCurrentRemoteViewportSize, rememberRemoteViewportSize, remoteViewportSizeRef])

  const waitForRemoteViewportSize =
    useCallback(async (): Promise<RemoteBrowserViewportSize | null> => {
      for (let i = 0; i < 3; i += 1) {
        const next = readCurrentRemoteViewportSize()
        if (next) {
          return rememberRemoteViewportSize(next)
        }
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => resolve())
        })
      }
      return readRemoteViewportSize()
    }, [readCurrentRemoteViewportSize, readRemoteViewportSize, rememberRemoteViewportSize])

  useLayoutEffect(() => {
    runtimeTargetRef.current = runtimeTarget
    runtimeWorktreeRef.current = runtimeWorktree
    readRemoteViewportSizeRef.current = readRemoteViewportSize
  }, [readRemoteViewportSize, runtimeTarget, runtimeWorktree])

  const syncRemoteViewport = useCallback(
    (pageId: string): Promise<void> => getCssViewportSync().sync(pageId),
    [getCssViewportSync]
  )

  useEffect(() => {
    if (!isActive) {
      return
    }
    const element = remoteViewportRef.current
    if (!element) {
      return
    }
    const scheduleSync = (): void => {
      readRemoteViewportSize()
      if (remoteViewportTimerRef.current !== null) {
        window.clearTimeout(remoteViewportTimerRef.current)
      }
      remoteViewportTimerRef.current = window.setTimeout(() => {
        remoteViewportTimerRef.current = null
        const pageId = lifecycle.tokens.remotePage
        if (!pageId || !isActiveRef.current) {
          return
        }
        // Restart or binary UpdateViewport applies emulation before confirmation re-reads CSS size; reading now sees the old viewport.
        if (lifecycle.restartForViewport(pageId)) {
          getCssViewportSync().invalidate()
        } else {
          void syncRemoteViewport(pageId).catch(() => {})
        }
      }, 150)
    }
    scheduleSync()
    const observer = new ResizeObserver(scheduleSync)
    observer.observe(element)
    return () => {
      observer.disconnect()
      if (remoteViewportTimerRef.current !== null) {
        window.clearTimeout(remoteViewportTimerRef.current)
        remoteViewportTimerRef.current = null
      }
    }
  }, [
    getCssViewportSync,
    isActive,
    isActiveRef,
    lifecycle,
    readRemoteViewportSize,
    remoteViewportRef,
    remoteViewportTimerRef,
    syncRemoteViewport
  ])

  const { commitDecodedFrame, pendingFrameDecodeRef } = frameState
  const syncRemoteViewportRef = useRef(syncRemoteViewport)
  useLayoutEffect(() => {
    syncRemoteViewportRef.current = syncRemoteViewport
  }, [syncRemoteViewport])
  const updateStreamFrame = useCallback(
    (token: RemoteBrowserStreamToken, bytes: Uint8Array<ArrayBufferLike>): void => {
      if (!decodePacerRef.current) {
        decodePacerRef.current = createRemoteBrowserFrameDecodePacer({
          isCurrentToken: (candidate) => lifecycle.tokens.isCurrentStreamToken(candidate),
          nextGeneration: () => {
            pendingFrameDecodeRef.current += 1
            return pendingFrameDecodeRef.current
          },
          isCurrentGeneration: (generation) => pendingFrameDecodeRef.current === generation,
          onDecoded: (nextUrl, metadata) => {
            const imageNode = imageRef.current
            if (imageNode) {
              imageNode.src = nextUrl
            }
            // A refit painted viewport or a page zoom (from any viewer, or a site's saved zoom) changes the CSS size.
            const deviceSize = `${metadata.deviceWidth}x${metadata.deviceHeight}@${metadata.zoomFactor ?? 1}`
            const previousDeviceSize = lastFrameDeviceSizeRef.current
            lastFrameDeviceSizeRef.current = deviceSize
            if (previousDeviceSize !== null && previousDeviceSize !== deviceSize) {
              getCssViewportSync().invalidate()
              const pageId = lifecycle.tokens.remotePage
              if (pageId) {
                void syncRemoteViewportRef.current(pageId).catch(() => {})
              }
            }
            commitDecodedFrame(nextUrl, metadata)
            setPaneBusy(false)
          }
        })
      }
      decodePacerRef.current.enqueue(token, bytes)
    },
    [
      commitDecodedFrame,
      getCssViewportSync,
      imageRef,
      lifecycle,
      pendingFrameDecodeRef,
      setPaneBusy
    ]
  )

  const clearStreamFrameWithQueue = useCallback((): void => {
    decodePacerRef.current?.clear()
    getCssViewportSync().invalidate()
    clearStreamFrame()
  }, [clearStreamFrame, getCssViewportSync])

  // Publish only callbacks from a committed render.
  useLayoutEffect(() => {
    streamBridgeRef.current = {
      applyTabInfo,
      clearFrame: clearStreamFrameWithQueue,
      handleFrameBytes: updateStreamFrame,
      closeMissingRemotePage,
      waitForViewportSize: waitForRemoteViewportSize,
      syncViewport: syncRemoteViewport
    }
  }, [
    applyTabInfo,
    clearStreamFrameWithQueue,
    closeMissingRemotePage,
    streamBridgeRef,
    syncRemoteViewport,
    updateStreamFrame,
    waitForRemoteViewportSize
  ])

  const reconnectRemoteStream = useCallback((): void => {
    // open() owns status; re-running its effect also recovers failed initial creation when no stream exists to resume.
    setPaneNotice(null)
    setReopenNonce((nonce) => nonce + 1)
  }, [setPaneNotice])

  useRemoteBrowserStreamActivation({
    activeRuntimeEnvironmentId,
    browserPageId,
    clearPendingRemoteInput,
    isActive,
    lifecycle,
    reopenNonce,
    runtimeWorktree,
    stagedPage
  })

  const resyncRemoteViewport = useCallback((): void => {
    const pageId = lifecycle.tokens.remotePage
    if (pageId) {
      // The frame after a zoom re-reads too, in case this read beat the guest's relayout.
      lastFrameDeviceSizeRef.current = ''
      void syncRemoteViewport(pageId).catch(() => {})
    }
  }, [lifecycle, syncRemoteViewport])

  return { reconnectRemoteStream, resyncRemoteViewport }
}
