import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import {
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  BackendWindowHostCoreCallSchema,
  BackendWindowOpenResultSchema,
  BackendWindowReleaseResultSchema,
  BackendWindowVisibilityStateSchema,
  buildWindowPayloadAction,
  type BackendWindowHostAction,
  type BackendWindowRestore,
  type BackendWindowRestoreResult,
  type BackendWindowTableRow
} from '#shared/backend/backend-window-host-contract'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { HeldPtyInputSegment } from '#shared/window-ownership/window-ownership-contracts'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { MainHeldPtyInputSegment } from '../runtime/terminal/pty/pty-window-holder-bridge'
import { executeMoveWorkspaceFromBackendMenu } from '../menu/app-menu-move-workspace'
import { localBotGroupsForOwnership } from '../runtime/construction/lazy-bot-runtime-hosts'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  WindowOwnershipPersistencePort,
  WindowOwnershipWindowPort
} from '../runtime/window-ownership/window-ownership-ports'
import { createNoopWindowOwnershipPorts } from '../runtime/window-ownership/window-ownership-validation'
import { withMovedProjectsInSavedWindows } from '../startup/wsl-move-saved-windows'
import { createBackendWindowReadyWaiters } from './backend-window-ready-waiters'
import { createBackendWindowTitles, type BackendWindowTitlesStore } from './backend-window-titles'

export type BackendWindowHostDeps = {
  readonly windowRestore?: BackendWindowRestore
  readonly runtime: OrcaRuntimeService
  readonly store?: BackendWindowTitlesStore & {
    markQuitPending?(): void
    resumeAfterQuitAborted?(): void
    getBots?(): readonly { readonly id: string; readonly folderWorkspaceId: string }[]
  }
  readonly registrar: AgentHookIpcRegistrar
  readonly callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
  readonly userDataPath: string
  readonly onWindowRowOpened?: (row: BackendWindowTableRow) => void
  readonly onRestoreFinished?: () => void
}
export type BackendWindowHost = { readonly installed: Promise<unknown>; dispose(): void }

const windowKeys = new WeakMap<OrcaRuntimeService, () => readonly string[]>()

export function backendWindowKeys(runtime: OrcaRuntimeService): readonly string[] {
  return windowKeys.get(runtime)?.() ?? []
}

const noop = () => {}

/** Owns backend window/persistence ownership ports over the control channel. */
export function installBackendWindowHost(deps: BackendWindowHostDeps): BackendWindowHost {
  const {
    runtime,
    store,
    registrar,
    callHost,
    userDataPath,
    onWindowRowOpened,
    onRestoreFinished
  } = deps
  const own = runtime.parts.window.windowOwnership
  let table = new Map<string, BackendWindowTableRow>()
  let fifo: Promise<void> = Promise.resolve()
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
    hasLayoutSubscription: (key) => runtime.parts.layout.hasLayoutSubscription(key),
    onLayoutSubscriptionReady: (listener) =>
      runtime.parts.layout.onLayoutSubscriptionReady(listener)
  })
  const rehydrate = (
    rendererId: number,
    segs: readonly HeldPtyInputSegment[]
  ): MainHeldPtyInputSegment[] =>
    segs.map((seg) => {
      if (!seg.ackId) {
        return seg
      }
      const { ackId } = seg
      let done = false
      return {
        ...seg,
        onSettled: (accepted: boolean) => {
          if (!done) {
            done = true
            send({ type: 'heldInputSettled', rendererId, ackId, accepted })
          }
        }
      }
    })

  const windows: WindowOwnershipWindowPort = {
    isLive,
    isCrashed: (k) => table.get(k)?.crashed === true,
    getRendererId: (k) => table.get(k)?.rendererId ?? null,
    getWindowId: (k) => table.get(k)?.windowId ?? null,
    isFocused: (k) => table.get(k)?.focused === true,
    isReady: (k) => isLive(k) && runtime.parts.layout.hasLayoutSubscription(k),
    listRegisteredWindowKeys: () => [...table.keys()],
    getBounds: () => null,
    translateLabel: (k) => titles.translateLabel(k),
    formatClaimsOverflow: (count) => titles.formatClaimsOverflow(count),
    openWindow: async (request) => {
      const title = own.describeClaimsTitle(request.claims ?? [request.primaryClaim])
      const raw = await ask({ type: 'open', request, title }).catch(() => null)
      const res = BackendWindowOpenResultSchema.safeParse(raw)
      if (!res.success || !res.data.ok) {
        return false
      }
      const { row } = res.data
      if (row && !table.has(row.windowKey)) {
        table.set(row.windowKey, row)
        onWindowRowOpened?.(row)
      }
      return true
    },
    openMainWindow: async (options) =>
      (await ask({ type: 'openMain', ...options }).catch(() => false)) === true,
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
    selectWorkspace: (windowKey, ref, options) => {
      if (table.has(windowKey)) {
        send({
          type: 'selectWorkspace',
          windowKey,
          ref,
          ...options
        })
      }
    },
    requestRelease: async (windowKey, request, timeoutMs) => {
      const raw = await ask({ type: 'release', windowKey, request, timeoutMs }).catch(() => null)
      const res = raw == null ? null : BackendWindowReleaseResultSchema.safeParse(raw)
      if (!res?.success || !res.data) {
        return null
      }
      const { response: r, rendererId } = res.data
      const heldInput = Object.fromEntries(
        Object.entries(r.heldInput).map(([id, segs]) => [id, rehydrate(rendererId, segs)])
      )
      return {
        transferId: r.transferId,
        heldInput,
        ...(r.flushIncomplete ? { flushIncomplete: true } : {})
      }
    },
    notifyReleaseAborted: (windowKey, transferId) =>
      send({ type: 'releaseAborted', windowKey, transferId }),
    broadcastChanged: (snapshot) => send({ type: 'changed', snapshot }),
    sendTransfersChanged: (workspaces) => send({ type: 'transfers', workspaces }),
    sendMoved: (windowKey, notice) => send({ type: 'moved', windowKey, notice }),
    sendMoveFailed: (windowKey, notice) => send({ type: 'moveFailed', windowKey, notice })
  }
  const persistence: WindowOwnershipPersistencePort = {
    setWindowPayload: (windowKey, payload, opts) =>
      send(buildWindowPayloadAction(windowKey, payload, opts)),
    clearWindowPayload: (windowKey) => send({ type: 'payload', windowKey })
  }
  windowKeys.set(runtime, windows.listRegisteredWindowKeys)
  own.setPorts({ windows, persistence })
  const titles = createBackendWindowTitles({ runtime, store, send, userDataPath })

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
        runtime.parts.layout.remoteServerLayouts.onWindowClosed(key)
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
      return own.groups.listOtherWindowTabs(req.args.askingWindowKey, req.args.alsoIn)
    }
    if (call === 'waitReady') {
      return waitUntilReady(req.args.windowKey, req.args.timeoutMs)
    }
    if (call === 'restore') {
      if (!deps.windowRestore) {
        void own
          .beginRestore(withMovedProjectsInSavedWindows(req.args.records, deps.userDataPath), {})
          .catch(noop)
      }
      await own.claimsReady
      const restorable: BackendWindowRestoreResult['restorable'] = []
      for (const windowKey of new Set(req.args.records.map((r) => r.windowKey))) {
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
      await fifo
      return { restorable }
    }
    if (call === 'finishRestore') {
      try {
        if (own.isFrozenForQuit()) {
          return false
        }
        if (!(await own.finishRestore(new Set(req.args.registeredWindowKeys)))) {
          return false
        }
        for (const key of req.args.registeredWindowKeys) {
          if (key !== MAIN_WINDOW_KEY && runtime.parts.layout.hasLayoutSubscription(key)) {
            own.syncWindowPtyHolders(key)
          }
        }
        own.settleOwners()
        await fifo
      } catch (error) {
        console.warn('[backend-window-host] finishRestore failed:', error)
        throw error
      }
      if (own.isFrozenForQuit()) {
        return false
      }
      onRestoreFinished?.()
      return null
    }
    if (call === 'quitFreeze') {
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
      return (await fifo, null)
    }
    if (call === 'moveWorkspace') {
      const res = await executeMoveWorkspaceFromBackendMenu({
        ownership: own,
        windowKey: req.args.windowKey,
        kind: req.args.kind,
        localBots: store?.getBots?.(),
        getLocalBotGroups: () => localBotGroupsForOwnership(runtime),
        sendMoveFailed: (notice) => windows.sendMoveFailed(req.args.windowKey, notice)
      })
      return (await fifo, res)
    }
    own.groups.deliverLateHeldInput(
      req.args.ptyId,
      rehydrate(req.args.rendererId, req.args.segments),
      new Set(req.args.allowedWorkspaces)
    )
    return null
  })

  const restore = deps.windowRestore
  const installed = restore
    ? Promise.race([
        own.beginRestore(
          withMovedProjectsInSavedWindows(restore.records, deps.userDataPath),
          restore.owners
        ),
        own.claimsReady
      ])
    : own.claimsReady
  return {
    installed,
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      titles.dispose()
      windowKeys.delete(runtime)
      table.clear()
      cancelAll()
      registrar.removeHandler?.(BACKEND_WINDOW_HOST_CORE_CHANNEL)
      registrar.removeListener?.('window:visibility', onVisibility)
      own.setPorts(createNoopWindowOwnershipPorts())
    }
  }
}
