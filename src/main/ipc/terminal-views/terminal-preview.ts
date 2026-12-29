import type { WebContents } from 'electron'
import {
  LOCAL_PREVIEW_CLIENT_PREFIX,
  type TerminalPreviewConnectResult,
  type TerminalPreviewSnapshot
} from '../../../shared/terminal/replay/terminal-preview'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  TERMINAL_PREVIEW_OUTPUT_BATCH_MAX_BYTES,
  TerminalPreviewOutputStream
} from './terminal-preview-output-stream'

const PREVIEW_ID_MAX_LENGTH = 4096

function isValidPtyId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PREVIEW_ID_MAX_LENGTH
}

type PreviewRenderer = Pick<WebContents, 'id' | 'send' | 'isDestroyed'>
type Lifetime = { signal: AbortSignal; dispose(): void }

export type PreviewHandler<T> = (event: { sender: T }, args: Record<string, unknown>) => unknown

/** Pop-out terminal transport with an atomic snapshot/live boundary. */
export function registerTerminalPreviewHandlers<T extends PreviewRenderer>(
  runtime: OrcaRuntimeService,
  ipc: { handle(channel: string, handler: PreviewHandler<T>): void },
  {
    isAllowedRenderer,
    watchRendererGone
  }: {
    isAllowedRenderer(sender: T): boolean
    watchRendererGone(sender: T): Lifetime
  }
): void {
  const subscriptionsByContents = new Map<number, Map<string, TerminalPreviewOutputStream>>()
  // Unsubscribe or renderer document retirement releases the host pane's grid claim.
  const fitClaimsByContents = new Map<number, Map<string, symbol>>()
  const rendererLifetimes = new Map<number, Lifetime>()

  const previewViewerKey = (contentsId: number): string =>
    `${LOCAL_PREVIEW_CLIENT_PREFIX}${contentsId}`

  const releaseFitClaim = (contentsId: number, ptyId: string): void => {
    const claimed = fitClaimsByContents.get(contentsId)
    if (!claimed?.delete(ptyId)) {
      return
    }
    if (claimed.size === 0) {
      fitClaimsByContents.delete(contentsId)
    }
    void runtime.parts.views
      .unregisterRemoteDesktopViewer(ptyId, previewViewerKey(contentsId))
      .catch(() => undefined)
  }

  const removeSubscription = (subscription: TerminalPreviewOutputStream): void => {
    const perPty = subscriptionsByContents.get(subscription.contents.id)
    if (perPty?.get(subscription.ptyId) === subscription) {
      perPty.delete(subscription.ptyId)
    }
  }

  const disposeContents = (contentsId: number): void => {
    const lifetime = rendererLifetimes.get(contentsId)
    rendererLifetimes.delete(contentsId)
    lifetime?.dispose()
    const perPty = subscriptionsByContents.get(contentsId)
    if (perPty) {
      for (const subscription of perPty.values()) {
        subscription.dispose()
      }
      subscriptionsByContents.delete(contentsId)
    }
    for (const ptyId of fitClaimsByContents.get(contentsId)?.keys() ?? []) {
      releaseFitClaim(contentsId, ptyId)
    }
  }

  const subscriptionsFor = (contents: T): Map<string, TerminalPreviewOutputStream> => {
    let perPty = subscriptionsByContents.get(contents.id)
    if (!perPty) {
      perPty = new Map()
      subscriptionsByContents.set(contents.id, perPty)
      const lifetime = watchRendererGone(contents)
      rendererLifetimes.set(contents.id, lifetime)
      lifetime.signal.addEventListener('abort', () => disposeContents(contents.id), { once: true })
    }
    return perPty
  }

  ipc.handle(
    'terminalPreview:connect',
    async (
      event,
      args: { ptyId?: unknown; opts?: { scrollbackRows?: unknown } }
    ): Promise<TerminalPreviewConnectResult> => {
      if (!isAllowedRenderer(event.sender) || !isValidPtyId(args?.ptyId)) {
        return { snapshot: null, replay: [] }
      }
      const ptyId = args.ptyId
      const perPty = subscriptionsFor(event.sender)
      perPty.get(ptyId)?.dispose()

      const subscription = new TerminalPreviewOutputStream(
        event.sender,
        ptyId,
        runtime.parts.views.registerRawTerminalViewSubscriber(ptyId),
        removeSubscription
      )
      const unsubscribeData = runtime.parts.output.subscribeToTerminalData(ptyId, (data, meta) =>
        subscription.append(data, meta)
      )
      let previewSize = runtime.parts.ptyHost.getTerminalSize(ptyId)
      // Grid changes invalidate parsing at the old width; reconnect from a new authoritative snapshot.
      const unsubscribeResize = runtime.parts.views.subscribeToTerminalResize(ptyId, (event) => {
        if (previewSize?.cols === event.cols && previewSize.rows === event.rows) {
          return
        }
        previewSize = { cols: event.cols, rows: event.rows }
        subscription.requestResync()
      })
      subscription.setDataSubscription(() => {
        unsubscribeData()
        unsubscribeResize()
      })
      perPty.set(ptyId, subscription)

      const requestedRows = args.opts?.scrollbackRows
      const scrollbackRows =
        typeof requestedRows === 'number' && Number.isFinite(requestedRows)
          ? Math.max(0, Math.min(1000, Math.floor(requestedRows)))
          : undefined
      let snapshot: TerminalPreviewSnapshot | null
      let resyncRequired = false
      try {
        snapshot = await runtime.parts.screens.serializeTerminalBuffer(ptyId, { scrollbackRows })
        if (subscription.consumeInitialOverflow() && !subscription.disposed) {
          snapshot = await runtime.parts.screens.serializeTerminalBuffer(ptyId, { scrollbackRows })
          if (subscription.consumeInitialOverflow()) {
            // Never replay across an output gap; reconnect while retaining the previous frame.
            resyncRequired = true
          }
        }
      } catch {
        subscription.dispose()
        return { snapshot: null, replay: [] }
      }
      if (subscription.disposed) {
        return { snapshot: null, replay: [] }
      }
      if (!snapshot) {
        // Failed lookup has no future live boundary; release presence without waiting for unsubscribe.
        subscription.dispose()
        return { snapshot: null, replay: [] }
      }
      previewSize = { cols: snapshot.cols, rows: snapshot.rows }

      const replay = subscription.completeSnapshot(snapshot.seq)
      if (resyncRequired) {
        // Retired streams must not acknowledge bytes belonging to their replacement.
        subscription.pauseForReconnect()
      }
      return { snapshot, replay, ...(resyncRequired ? { resyncRequired: true } : {}) }
    }
  )

  ipc.handle(
    'terminalPreview:input',
    (event, args: { ptyId?: unknown; data?: unknown }): Promise<boolean> => {
      if (
        !isAllowedRenderer(event.sender) ||
        !isValidPtyId(args?.ptyId) ||
        typeof args.data !== 'string'
      ) {
        return Promise.resolve(false)
      }
      return runtime.parts.input.writeTerminalPreviewInput(args.ptyId, args.data)
    }
  )

  ipc.handle(
    'terminalPreview:ack',
    (event, args: { ptyId?: unknown; bytes?: unknown; discarded?: unknown }): void => {
      if (
        !isAllowedRenderer(event.sender) ||
        !isValidPtyId(args?.ptyId) ||
        typeof args.bytes !== 'number' ||
        !Number.isFinite(args.bytes) ||
        args.bytes <= 0 ||
        args.bytes > TERMINAL_PREVIEW_OUTPUT_BATCH_MAX_BYTES
      ) {
        return
      }
      const subscription = subscriptionsByContents.get(event.sender.id)?.get(args.ptyId)
      if (args.discarded === true) {
        // Finish outstanding credits on this stream before replacing the incomplete grid.
        subscription?.requestResync()
      }
      subscription?.acknowledge(args.bytes)
    }
  )

  // Return effective viewer-claimed size so the renderer can scale when phone priority prevents fitting.
  ipc.handle(
    'terminalPreview:fit',
    async (
      event,
      args: { ptyId?: unknown; cols?: unknown; rows?: unknown }
    ): Promise<{ cols: number; rows: number } | null> => {
      if (
        !isAllowedRenderer(event.sender) ||
        !isValidPtyId(args?.ptyId) ||
        typeof args.cols !== 'number' ||
        typeof args.rows !== 'number' ||
        !Number.isFinite(args.cols) ||
        !Number.isFinite(args.rows)
      ) {
        return null
      }
      const ptyId = args.ptyId
      // Install destruction cleanup even if this claim outlives its current output stream.
      subscriptionsFor(event.sender)
      let claimed = fitClaimsByContents.get(event.sender.id)
      if (!claimed) {
        claimed = new Map()
        fitClaimsByContents.set(event.sender.id, claimed)
      }
      const claimToken = Symbol('terminal-preview-fit')
      claimed.set(ptyId, claimToken)
      const viewerKey = previewViewerKey(event.sender.id)
      try {
        const applied = await runtime.parts.views.updateRemoteDesktopViewer(
          ptyId,
          viewerKey,
          viewerKey,
          args.cols,
          args.rows
        )
        if (fitClaimsByContents.get(event.sender.id)?.get(ptyId) !== claimToken) {
          return null
        }
        if (!applied) {
          releaseFitClaim(event.sender.id, ptyId)
          return null
        }
      } catch {
        if (fitClaimsByContents.get(event.sender.id)?.get(ptyId) === claimToken) {
          releaseFitClaim(event.sender.id, ptyId)
        }
        return null
      }
      return runtime.parts.ptyHost.getTerminalSize(ptyId)
    }
  )

  ipc.handle('terminalPreview:unsubscribe', (event, args: { ptyId?: unknown }): void => {
    if (!isAllowedRenderer(event.sender) || !isValidPtyId(args?.ptyId)) {
      return
    }
    subscriptionsByContents.get(event.sender.id)?.get(args.ptyId)?.dispose()
    releaseFitClaim(event.sender.id, args.ptyId)
  })
}
