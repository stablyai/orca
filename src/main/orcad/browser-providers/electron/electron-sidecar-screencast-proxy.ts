import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserScreencastStartResult } from '../../../runtime/browser/screencast/browser-screencast-contracts'
import { registerBrowserScreencastFrameCredit } from '../../../runtime/browser/screencast/browser-screencast-frame-credit'
import { mintBrowserScreencastSubscriptionId } from '../../../runtime/browser/screencast/browser-screencast-subscription-id'
import { SCREENCAST_PENDING_FRAME_RETRY_MS } from '../../../runtime/browser/screencast/browser-screencast-subscriber-frame-delivery'
import type { RpcBinarySender } from '../../../runtime/rpc/transports/rpc-binary-sender'
import {
  openOrcadSidecarStream,
  type OrcadSidecarStreamHandle
} from '../orcad-sidecar-runtime-client'
import type {
  ElectronSidecarPage,
  ElectronSidecarTabRegistry
} from './electron-sidecar-tab-registry'

const READY_TIMEOUT_MS = 30_000
const MAX_PRE_READY_BUFFERED_EVENTS = 64

const SidecarReadyResult = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('ready'),
      subscriptionId: z.string(),
      browserPageId: z.string(),
      format: z.enum(['jpeg', 'png']),
      tab: z.record(z.string(), z.unknown()).optional(),
      frameAck: z.literal(true).optional()
    })
    .passthrough()
)
const SidecarStreamEvent = lazyZodSchema(() => z.object({ type: z.string() }).passthrough())

export type SidecarScreencastStreamOptions = {
  sendBinary: RpcBinarySender
  emit?: (event: BrowserScreencastResult) => void
  pairedDeviceId?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Proxies browser.screencast from orcad to the installed Electron sidecar over a dedicated local stream socket. */
export async function proxyElectronSidecarScreencast(input: {
  metadata: RuntimeMetadata
  targetPage: ElectronSidecarPage
  tabs: ElectronSidecarTabRegistry
  params: Record<string, unknown>
  stream: SidecarScreencastStreamOptions
  onReadyTab?: (tab: Record<string, unknown>) => void
  sendAck?: (sidecarSubscriptionId: string, seq: number) => Promise<unknown> | boolean
}): Promise<BrowserScreencastStartResult> {
  const { metadata, targetPage, tabs, params, stream, onReadyTab } = input

  // Strip fields owned by orcad (driverEvents) or needing unproxied sidecar RPCs/WS binary control.
  const {
    worktree: _worktree,
    binaryControl: _binaryControl,
    driverEvents: _driverEvents,
    pagePrompts: _pagePrompts,
    fileChoosers: _fileChoosers,
    downloadCopyStreams: _downloadCopyStreams,
    prints: _prints,
    clipboardWrites,
    clipboardViewerId: _clipboardViewerId,
    ...rest
  } = params
  const publicSubscriptionId = mintBrowserScreencastSubscriptionId(
    targetPage.publicPageId,
    randomUUID()
  )

  let readySettled = false
  let framesOpen = false
  let eventsOpen = false
  let stopped = false
  let pendingFrame: Uint8Array | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const bufferedEvents: BrowserScreencastResult[] = []
  let releaseFrameCredit: (() => void) | null = null
  let handle: OrcadSidecarStreamHandle | null = null
  let resolveReady!: (ready: BrowserScreencastStartResult['ready']) => void
  let rejectReady!: (error: Error) => void
  const readyPromise = new Promise<BrowserScreencastStartResult['ready']>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })

  const clearRetryTimer = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const scheduleFrameRetry = (): void => {
    if (stopped || retryTimer) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!stopped && framesOpen && pendingFrame) {
        const bytes = pendingFrame
        pendingFrame = null
        deliverFrame(bytes)
      }
    }, SCREENCAST_PENDING_FRAME_RETRY_MS)
    retryTimer.unref?.()
  }

  const deliverFrame = (bytes: Uint8Array): void => {
    if (stopped) {
      return
    }
    if (!framesOpen) {
      pendingFrame = bytes
      return
    }
    const result = stream.sendBinary(bytes, { dropWhenBacklogged: true })
    if (result === 'backlogged' || result === false) {
      pendingFrame = bytes
      scheduleFrameRetry()
    } else {
      pendingFrame = null
      clearRetryTimer()
    }
  }

  const emitRewritten = (raw: Record<string, unknown>): void => {
    const rewrittenRaw = tabs.rewriteResult(raw)
    if (!isRecord(rewrittenRaw)) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sidecar screencast events conform to BrowserScreencastResult and only have page/subscription IDs rewritten.
    const event = (
      typeof rewrittenRaw.subscriptionId === 'string'
        ? { ...rewrittenRaw, subscriptionId: publicSubscriptionId }
        : rewrittenRaw
    ) as BrowserScreencastResult
    if (eventsOpen) {
      stream.emit?.(event)
    } else if (bufferedEvents.length < MAX_PRE_READY_BUFFERED_EVENTS) {
      bufferedEvents.push(event)
    }
  }

  const forwardAck = (sidecarSubId: string, seq: number): void => {
    if (stopped) {
      return
    }
    if (input.sendAck) {
      void Promise.resolve(input.sendAck(sidecarSubId, seq)).catch(() => {})
      return
    }
    handle?.sendAck(sidecarSubId, seq)
  }

  handle = await openOrcadSidecarStream(
    metadata,
    'browser.screencast',
    {
      ...rest,
      page: targetPage.sidecarPageId,
      ...(clipboardWrites === 1 && stream.pairedDeviceId
        ? { clipboardWrites: 1, clipboardViewerId: stream.pairedDeviceId }
        : {})
    },
    {
      onBinary: deliverFrame,
      onEvent: (raw) => {
        const parsedEvent = SidecarStreamEvent.safeParse(raw)
        if (!parsedEvent.success) {
          return
        }
        if (!readySettled && parsedEvent.data.type === 'ready') {
          const parsedReady = SidecarReadyResult.safeParse(raw)
          readySettled = true
          if (!parsedReady.success) {
            rejectReady(
              new BrowserError('browser_error', 'Sidecar returned invalid screencast ready.')
            )
            handle?.close()
            return
          }
          const sidecarReady = parsedReady.data
          const rewrittenRaw = tabs.rewriteResult(sidecarReady)
          const rewrittenReady = isRecord(rewrittenRaw) ? rewrittenRaw : sidecarReady
          if (sidecarReady.frameAck === true) {
            const sidecarSubId = sidecarReady.subscriptionId
            releaseFrameCredit = registerBrowserScreencastFrameCredit(
              publicSubscriptionId,
              stream.pairedDeviceId,
              {
                canSend: () => true,
                recordSent: () => {},
                acknowledge: (seq) => forwardAck(sidecarSubId, seq),
                dispose: () => {}
              }
            )
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SidecarReadyResult validates the required ready fields and rewriteResult preserves their shape.
          resolveReady({
            ...rewrittenReady,
            type: 'ready',
            subscriptionId: publicSubscriptionId,
            browserPageId: targetPage.publicPageId,
            format: sidecarReady.format
          } as BrowserScreencastStartResult['ready'])
          if (isRecord(rewrittenReady.tab)) {
            try {
              onReadyTab?.(rewrittenReady.tab)
            } catch {}
          }
          return
        }
        if (!readySettled && parsedEvent.data.type === 'error') {
          readySettled = true
          const message =
            typeof parsedEvent.data.message === 'string' && parsedEvent.data.message.length > 0
              ? parsedEvent.data.message
              : 'Electron browser sidecar screencast failed.'
          rejectReady(new BrowserError('browser_error', message))
          handle?.close()
          return
        }
        if (parsedEvent.data.type === 'end') {
          handle?.close()
          return
        }
        emitRewritten(parsedEvent.data)
      },
      onError: (error) => {
        if (!readySettled) {
          readySettled = true
          rejectReady(error)
        } else if (!(
          error instanceof BrowserError &&
          isRecord(error.data) &&
          error.data.reason === 'transport'
        )) {
          emitRewritten({ type: 'error', message: error.message })
        }
      }
    }
  )

  const cleanup = (): void => {
    stopped = true
    pendingFrame = null
    clearRetryTimer()
    releaseFrameCredit?.()
    releaseFrameCredit = null
    handle?.close()
  }

  const readyTimer = setTimeout(() => {
    if (!readySettled) {
      readySettled = true
      rejectReady(
        new BrowserError('browser_timeout', 'Electron browser sidecar screencast timed out.')
      )
      cleanup()
    }
  }, READY_TIMEOUT_MS)
  readyTimer.unref?.()

  const done = handle.done.finally(() => {
    clearTimeout(readyTimer)
    if (!readySettled) {
      readySettled = true
      rejectReady(
        new BrowserError(
          'browser_unavailable',
          'Electron browser sidecar screencast closed before ready.',
          { reason: 'transport' }
        )
      )
    }
    cleanup()
  })

  let ready: BrowserScreencastStartResult['ready']
  try {
    ready = await readyPromise
  } catch (error) {
    clearTimeout(readyTimer)
    cleanup()
    throw error
  }
  clearTimeout(readyTimer)

  return {
    subscriptionId: publicSubscriptionId,
    ready,
    flushPendingFrame: () => {
      framesOpen = true
      if (pendingFrame) {
        const frame = pendingFrame
        pendingFrame = null
        deliverFrame(frame)
      }
    },
    startViewerEvents: () => {
      eventsOpen = true
      while (bufferedEvents.length > 0) {
        stream.emit?.(bufferedEvents.shift()!)
      }
    },
    session: { done, stop: cleanup, updateViewport: async () => {} }
  }
}
