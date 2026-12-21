import type { BackendRuntimeCoreIpcHostParams } from '../../shared/backend/backend-runtime-contract'
import {
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  BackendWindowHostCoreCallSchema,
  BackendWindowOpenResultSchema,
  BackendWindowReleaseResultSchema,
  BackendWindowVisibilityStateSchema,
  type BackendWindowHostAction,
  type BackendWindowRestoreResult,
  type BackendWindowTableRow
} from '../../shared/backend/backend-window-host-contract'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type { HeldPtyInputSegment } from '../../shared/window-ownership/window-ownership-contracts'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { MainHeldPtyInputSegment } from '../ipc/pty/delivery/pty-window-holder-bridge'
import { executeMoveWorkspaceFromBackendMenu } from '../menu/app-menu-move-workspace'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  WindowOwnershipPersistencePort,
  WindowOwnershipWindowPort
} from '../runtime/window-ownership/window-ownership-ports'
import { createNoopWindowOwnershipPorts } from '../runtime/window-ownership/window-ownership-validation'
import { createBackendWindowReadyWaiters } from './backend-window-ready-waiters'
import { createBackendWindowTitles, type BackendWindowTitlesStore } from './backend-window-titles'

export type BackendWindowHostDeps = {
  readonly runtime: OrcaRuntimeService
  readonly store?: BackendWindowTitlesStore & {
    markQuitPending?(): void
    resumeAfterQuitAborted?(): void
    getBots?(): readonly { readonly id: string; readonly folderWorkspaceId: string }[]
  }
  readonly registrar: AgentHookIpcRegistrar
  readonly callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}
export type BackendWindowHost = { dispose(): void }

const noop = () => {}

/** Owns backend window/persistence ownership ports over the control channel. */
export function installBackendWindowHost(deps: BackendWindowHostDeps): BackendWindowHost {
  const { runtime, store, registrar, callHost } = deps
  const own = runtime.windowOwnership
  let table = new Map<string, BackendWindowTableRow>()
  let fifo: Promise<void> = Promise.resolve()
  let openGeneration = 0
  let disposed = false

  const send = (action: BackendWindowHostAction): void => {
    if (!disposed) {
      fifo = fifo.then(() =>
        disposed ? undefined : callHost({ op: 'window', action }).then(noop, noop)
      )
    }
  }
  const ask = async (action: BackendWindowHostAction): Promise<unknown> => {
    await fifo
    return disposed ? undefined : callHost({ op: 'window', action })
  }
  const isLive = (k: string): boolean => table.get(k)?.crashed === false
  const { waitUntilReady, cancelWaiters, cancelAll } = createBackendWindowReadyWaiters({
    isDisposed: () => disposed,
    isLive,
    hasLayoutSubscription: (key) => runtime.hasLayoutSubscription(key),
    onLayoutSubscriptionReady: (listener) => runtime.onLayoutSubscriptionReady(listener)
  })
  const rehydrate = (
    rendererId: number,
    segs: readonly HeldPtyInputSegment[]
  ): MainHeldPtyInputSegment[] =>
    segs.map((seg) => {
      const { ackId } = seg
      if (!ackId) {
        return seg
      }
      let done = false
      const onSettled = (accepted: boolean): void => {
        if (!done) {
          done = true
          send({ type: 'heldInputSettled', rendererId, ackId, accepted })
        }
      }
      return { ...seg, onSettled }
    })

  const windows: WindowOwnershipWindowPort = {
    isLive,
    isCrashed: (k) => table.get(k)?.crashed === true,
    getRendererId: (k) => table.get(k)?.rendererId ?? null,
    getWindowId: (k) => table.get(k)?.windowId ?? null,
    isFocused: (k) => table.get(k)?.focused === true,
    isReady: (k) => isLive(k) && runtime.hasLayoutSubscription(k),
    listRegisteredWindowKeys: () => [...table.keys()],
    getBounds: () => null,
    translateLabel: (k) => titles.translateLabel(k),
    openWindow: async (request) => {
      const title = own.describeClaimsTitle(request.claims ?? [request.primaryClaim])
      // Capture the generation before ask waits for queued persistence actions.
      const raw = await ask({ type: 'open', request, title, openGeneration }).catch(() => null)
      const res = BackendWindowOpenResultSchema.safeParse(raw)
      if (!res.success || !res.data.ok) {
        return false
      }
      const { row } = res.data
      if (row && !table.has(row.windowKey)) {
        table.set(row.windowKey, row)
      }
      return true
    },
    openMainWindow: async () => (await ask({ type: 'openMain' }).catch(() => false)) === true,
    waitUntilReady,
    destroyWindow: (windowKey) => send({ type: 'destroy', windowKey }),
    closeWindow: (windowKey) => send({ type: 'close', windowKey }),
    focusWindow: (windowKey, mode) => {
      const row = table.get(windowKey)
      if (!row) {
        return false
      }
      if (row.crashed && windowKey !== MAIN_WINDOW_KEY) {
        void own.handleWindowRendererGone(windowKey, row.rendererId).catch(noop)
        return false
      }
      send({ type: 'focus', windowKey, mode })
      return true
    },
    requestRelease: async (windowKey, request, timeoutMs) => {
      const raw = await ask({ type: 'release', windowKey, request, timeoutMs }).catch(() => null)
      const res = raw == null ? null : BackendWindowReleaseResultSchema.safeParse(raw)
      if (!res?.success || !res.data) {
        return null
      }
      const { response: r, rendererId } = res.data
      const pairs = Object.entries(r.heldInput).map(([id, segs]) => [
        id,
        rehydrate(rendererId, segs)
      ])
      const heldInput = Object.fromEntries(pairs)
      return {
        transferId: r.transferId,
        heldInput,
        ...(r.flushIncomplete ? { flushIncomplete: true } : {})
      }
    },
    notifyReleaseAborted: (windowKey, transferId) =>
      send({ type: 'releaseAborted', windowKey, transferId }),
    broadcastChanged: (snapshot) => send({ type: 'changed', snapshot }),
    sendMoved: (windowKey, notice) => send({ type: 'moved', windowKey, notice }),
    sendMoveFailed: (windowKey, notice) => send({ type: 'moveFailed', windowKey, notice }),
    onBotMovesCommitted: (moves) => moves.length > 0 && send({ type: 'botMoves', moves })
  }
  const persistence: WindowOwnershipPersistencePort = {
    setWindowPayload: (windowKey, payload, opts) => {
      const parentWindowKey = opts?.parentWindowKey
      send({ type: 'payload', windowKey, payload, ...(parentWindowKey ? { parentWindowKey } : {}) })
    },
    clearWindowPayload: (windowKey) => send({ type: 'payload', windowKey })
  }
  own.setPorts({ windows, persistence })
  const titles = createBackendWindowTitles({ runtime, store, send })

  const onVisibility = (_event: unknown, payload: unknown): void => {
    const parsed = disposed ? null : BackendWindowVisibilityStateSchema.safeParse(payload)
    if (!parsed?.success) {
      return
    }
    const prevTable = table
    table = new Map(parsed.data.windows.map((row) => [row.windowKey, row]))
    for (const key of prevTable.keys()) {
      if (!table.has(key)) {
        cancelWaiters(key)
        if (key !== MAIN_WINDOW_KEY && !own.isFrozenForQuit()) {
          void own.handleWindowUnregistered(key).catch(noop)
        }
      }
    }
    for (const [key, row] of table) {
      const prev = prevTable.get(key)
      if (row.crashed && !(prev?.crashed === true && prev.rendererId === row.rendererId)) {
        cancelWaiters(key)
      }
    }
    titles.onVisibility(parsed.data.labels, parsed.data.reconnected)
  }

  registrar.on('window:visibility', onVisibility)
  registrar.handle(BACKEND_WINDOW_HOST_CORE_CHANNEL, async (_event, raw: unknown) => {
    if (disposed) {
      throw new Error('Backend window host is disposed.')
    }
    const req = BackendWindowHostCoreCallSchema.parse(raw)
    const { call } = req
    if (call === 'closing' || call === 'settled') {
      const res =
        call === 'closing'
          ? await own.handleWindowClosing(req.args.windowKey, req.args.bounds)
          : (await own.waitForOwnershipSettled(), null)
      await fifo
      return res
    }
    if (call === 'snapshot') {
      await own.claimsReady
      return own.claimsSnapshot()
    }
    if (call === 'otherWindowTabs') {
      return own.groups.listOtherWindowTabs(req.args.askingWindowKey)
    }
    if (call === 'waitReady') {
      return waitUntilReady(req.args.windowKey, req.args.timeoutMs)
    }
    if (call === 'restore') {
      void own.beginRestore(Promise.resolve(req.args.records)).catch(noop)
      await own.claimsReady
      const seen = new Set<string>()
      const restorable: BackendWindowRestoreResult['restorable'] = []
      for (const { windowKey } of req.args.records) {
        if (!seen.has(windowKey)) {
          seen.add(windowKey)
          const r = own.getRestoredWindowRecord(windowKey)
          if (r) {
            restorable.push({
              windowKey: r.windowKey,
              kind: r.kind,
              payload: r.payload,
              title: own.describeClaimsTitle(r.payload.claims)
            })
          }
        }
      }
      await fifo
      return { restorable }
    }
    if (call === 'finishRestore') {
      await own.finishRestore(new Set(req.args.registeredWindowKeys))
      for (const key of req.args.registeredWindowKeys) {
        if (key !== MAIN_WINDOW_KEY && runtime.hasLayoutSubscription(key)) {
          own.syncWindowPtyHolders(key)
        }
      }
      await fifo
      return null
    }
    if (call === 'quitFreeze') {
      const generation = req.args.openGeneration ?? 0
      // A reconnect can deliver the cancellation without the freeze that would expire pending opens.
      if (!req.args.frozen && generation !== openGeneration) {
        own.cancelPendingWindowOpens()
      }
      openGeneration = generation
      if (req.args.frozen) {
        own.freezeForQuit()
        store?.markQuitPending?.()
      } else {
        own.resumeAfterQuitAborted()
        store?.resumeAfterQuitAborted?.()
      }
      await fifo
      return null
    }
    if (call === 'rendererGone') {
      const { windowKey, rendererId } = req.args
      if (windowKey !== MAIN_WINDOW_KEY && !own.isFrozenForQuit()) {
        const row = table.get(windowKey)
        if (row && (rendererId === null || row.rendererId === rendererId)) {
          table.set(windowKey, row.crashed ? row : { ...row, crashed: true })
          cancelWaiters(windowKey)
        }
        await own.handleWindowRendererGone(windowKey, rendererId)
        await fifo
      }
      return null
    }
    if (call === 'release') {
      await own.release(req.args.windowKey)
      await fifo
      return null
    }
    if (call === 'moveWorkspace') {
      const res = await executeMoveWorkspaceFromBackendMenu({
        ownership: own,
        windowKey: req.args.windowKey,
        kind: req.args.kind,
        localBots: store?.getBots?.(),
        sendMoveFailed: (notice) => windows.sendMoveFailed(req.args.windowKey, notice)
      })
      await fifo
      return res
    }
    const { ptyId, rendererId, segments, allowedWorkspaces } = req.args
    own.groups.deliverLateHeldInput(
      ptyId,
      rehydrate(rendererId, segments),
      new Set(allowedWorkspaces)
    )
    return null
  })

  return {
    dispose(): void {
      if (!disposed) {
        disposed = true
        titles.dispose()
        table.clear()
        cancelAll()
        registrar.removeHandler?.(BACKEND_WINDOW_HOST_CORE_CHANNEL)
        registrar.removeListener?.('window:visibility', onVisibility)
        const d = createNoopWindowOwnershipPorts()
        own.setPorts({ windows: d.windows, persistence: d.persistence })
      }
    }
  }
}
