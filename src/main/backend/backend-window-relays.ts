import { onSpeechWindowFocus } from '../speech/speech-model-warmup'
import { resumeSyntheticTitleSpinnerTimer } from '../startup/main-window/synthetic-title-runtime'
import { EventEmitter } from 'node:events'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import type { BackendWindowGraphLifecycleEvent } from '#shared/backend/backend-window-graph-ipc-channels'
import {
  BackendWindowVisibilityStateSchema,
  type BackendStatusBarVisibilitySnapshot,
  type BackendWindowTableRow
} from '#shared/backend/backend-window-host-contract'
import {
  lookupWindowRelayChannel,
  type BackendWindowRelayBroadcastChannel,
  type BackendWindowRelayWindowSendChannel
} from '#shared/backend/backend-window-relay-channels'
import { errorMessage } from '#shared/errors/error-message'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type {
  RendererReply,
  RendererRequest
} from '../runtime/construction/runtime-desktop-surface'
import type { StarNagWindows } from '../star-nag/service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { PtyRendererDelivery } from '../runtime/terminal/pty/pty-host-bindings'
import { requestRendererReply } from '../window/renderer-relays/renderer-reply-request'
import { createRuntimeRendererNotificationSender } from '../window/renderer-relays/runtime-renderer-notification-sender'
import { registerSleepingMailAvailability } from '../window/renderer-relays/sleeping-mail-window-relay'
import {
  clearProcessRuntimeNotifier,
  ensureProcessRuntimeNotifier
} from '../window/runtime-notifier/process-runtime-notifier'
import type {
  RuntimeNotifierWindow,
  RuntimeNotifierWindowsPort
} from '../window/runtime-notifier/runtime-notifier-targets'
import { setWorkspaceOwnerWindowResolver } from '../window/workspace-window-owner'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import type { BackendDesktopWindowSurface } from './backend-terminal-ipc-host'

type WindowEntry = {
  row: BackendWindowTableRow
  destroyed: boolean
  readonly emitter: EventEmitter
  readonly window: RuntimeNotifierWindow
  readonly notifications: ReturnType<typeof createRuntimeRendererNotificationSender>
}

function createWindowDirectory(
  runtime: OrcaRuntimeService,
  coreIpcHost: BackendCoreIpcHost,
  dispatchSend: (
    senderId: number | null,
    channel: BackendWindowRelayBroadcastChannel | BackendWindowRelayWindowSendChannel,
    args: unknown[],
    tag: string
  ) => void,
  onWindowsChanged: () => void
) {
  const byKey = new Map<string, WindowEntry>()
  const byId = new Map<number, WindowEntry>()
  const entryOf = new WeakMap<object, WindowEntry>()
  let anyVisible = true
  let disposed = false

  const live = (e: WindowEntry | undefined): WindowEntry | null => (e && !e.destroyed ? e : null)
  const liveEntries = () => [...byKey.values()].filter((e) => !e.destroyed && !e.row.crashed)
  const loaded = Promise.withResolvers<void>()
  const markNavigation = (id: number, loading: boolean, cancelled = false): void => {
    const entry = byId.get(id)
    if (!entry) {
      return
    }
    const { rendererId } = entry.row
    entry.row = { ...entry.row, loading }
    if (loading) {
      const details = { isMainFrame: true, isSameDocument: false }
      coreIpcHost.windowSenders.emit(rendererId, 'did-start-navigation', details, '', false, true)
      entry.notifications.onMainFrameReloadStarted()
      return
    }
    if (!cancelled) {
      entry.row.firstLoad = false
      coreIpcHost.windowSenders.emit(entry.row.rendererId, 'did-finish-load')
      if (entry.row.kind === 'main') {
        loaded.resolve()
      }
    }
    entry.notifications[cancelled ? 'onMainFrameReloadCancelled' : 'onMainFrameLoadFinished']()
  }
  const markCrashed = (e: WindowEntry): void => {
    e.row = e.row.crashed ? e.row : { ...e.row, crashed: true }
    e.notifications.onRendererProcessGone()
    coreIpcHost.windowSenders.cleanup(e.row.rendererId)
  }
  const closeEntry = (e: WindowEntry): void => {
    if (!e.destroyed) {
      e.destroyed = true
      e.notifications.close()
      coreIpcHost.windowSenders.cleanup(e.row.rendererId)
      e.emitter.emit('closed')
      e.emitter.removeAllListeners()
      byKey.delete(e.row.windowKey)
      byId.delete(e.row.windowId)
    }
  }
  const upsertRow = (row: BackendWindowTableRow): void => {
    if (row.kind === 'main' && !row.crashed && !row.loading && !row.firstLoad) {
      loaded.resolve()
    }
    const existing = byKey.get(row.windowKey)
    if (row.focused && !existing?.row.focused) {
      onSpeechWindowFocus()
    }
    if (
      existing &&
      existing.row.windowId === row.windowId &&
      existing.row.rendererId === row.rendererId
    ) {
      const previous = existing.row
      existing.row = row
      if (row.windowKey === MAIN_WINDOW_KEY) {
        const wasVisible = previous.visible && !previous.minimized
        const visible = row.visible && !row.minimized
        if (visible && !wasVisible) {
          existing.emitter.emit(previous.minimized ? 'restore' : 'show')
        } else if (wasVisible && !visible) {
          existing.emitter.emit(row.minimized ? 'minimize' : 'hide')
        } else if (
          visible &&
          row.focused &&
          (!previous.focused || previous.focusRank !== row.focusRank)
        ) {
          existing.emitter.emit('focus')
        } else if (visible && previous.focused && !row.focused) {
          existing.emitter.emit('blur')
        }
      }
      if (!previous.crashed && row.crashed) {
        markCrashed(existing)
      } else if (row.loading && !previous.loading && !row.crashed) {
        markNavigation(row.windowId, true)
      } else if (!row.crashed && !row.loading && (previous.loading || previous.crashed)) {
        markNavigation(row.windowId, false)
      }
      return
    }
    if (existing) {
      closeEntry(existing)
    }
    const prevById = byId.get(row.windowId)
    if (prevById) {
      closeEntry(prevById)
    }
    const emitter = new EventEmitter().setMaxListeners(0)
    const state = { row, destroyed: false }
    const lifecycle = {
      isCrashed: () => state.row.crashed,
      isLoadingMainFrame: () => state.row.loading || !!state.row.firstLoad
    }
    const win: RuntimeNotifierWindow = {
      get webContents() {
        return state.destroyed || state.row.crashed
          ? coreIpcHost.windowSenders.getExistingOrEphemeral(state.row.rendererId, lifecycle)
          : coreIpcHost.windowSenders.get(state.row.rendererId, lifecycle)
      },
      isDestroyed: () => state.destroyed,
      isFocused: () => !state.destroyed && state.row.focused,
      isVisible: () => !state.destroyed && (state.row.visible ?? anyVisible),
      isMinimized: () => !state.destroyed && (state.row.minimized ?? false),
      on: (ev, fn) => emitter.on(ev, fn),
      removeListener: (ev, fn) => emitter.removeListener(ev, fn)
    }
    const notifications = createRuntimeRendererNotificationSender({
      isWindowDestroyed: () => state.destroyed,
      webContents: {
        isDestroyed: () => state.destroyed || state.row.crashed,
        send: (ch, ...args) => {
          const info = lookupWindowRelayChannel(ch)
          if (info?.kind !== 'window') {
            throw new Error('renderer_unavailable')
          }
          dispatchSend(state.row.rendererId, info.channel, args, state.row.windowKey)
        }
      },
      onFailure: (reason) =>
        runtime.parts.graph.graphLifecycle.markGraphReloadFailed(row.windowId, reason)
    })
    const created: WindowEntry = Object.assign(state, { emitter, window: win, notifications })
    byKey.set(row.windowKey, created)
    byId.set(row.windowId, created)
    entryOf.set(win, created)
    if (row.crashed) {
      markCrashed(created)
    } else if (row.loading) {
      markNavigation(row.windowId, true)
    }
  }

  return {
    loaded: loaded.promise,
    byKey,
    byId,
    entryOf,
    live,
    liveEntries,
    applyVisibility(rows: readonly BackendWindowTableRow[], visible: boolean): void {
      anyVisible = visible
      const seen = new Set<string>()
      for (const row of rows) {
        if (row.windowId > 0 && row.rendererId > 0) {
          seen.add(row.windowKey)
          upsertRow(row)
        }
      }
      for (const [key, e] of byKey) {
        if (!seen.has(key)) {
          closeEntry(e)
        }
      }
    },
    ensureRow(row: BackendWindowTableRow): void {
      if (!disposed && row.windowId > 0 && row.rendererId > 0 && !byKey.has(row.windowKey)) {
        upsertRow(row)
        onWindowsChanged()
      }
    },
    onLifecycle(ev: BackendWindowGraphLifecycleEvent): void {
      if (ev.op === 'reloadStarted') {
        markNavigation(ev.windowId, true)
      } else if (ev.op === 'reloadCancelled' || ev.op === 'loadFinished') {
        markNavigation(ev.windowId, false, ev.op === 'reloadCancelled')
        if (ev.op === 'loadFinished' && ev.isMain && !disposed) {
          runtime.parts.resume.resendSleepingMailWorktrees()
        }
      } else if (ev.op === 'rendererFailed' || ev.op === 'windowClosed') {
        const e = byId.get(ev.windowId)
        if (!e) {
          return
        }
        if (ev.op === 'rendererFailed') {
          markCrashed(e)
        } else {
          closeEntry(e)
          onWindowsChanged()
        }
      }
    },
    sendToWindow(target: PtyRendererDelivery, channel: string, payload?: unknown): boolean {
      const e =
        lookupWindowRelayChannel(channel)?.kind === 'window'
          ? (entryOf.get(target) ??
            liveEntries().find((x) => x.row.rendererId === target.webContents.id))
          : null
      return Boolean(
        e &&
        !e.destroyed &&
        !e.row.crashed &&
        (payload === undefined
          ? e.notifications.send(channel)
          : e.notifications.send(channel, payload))
      )
    },
    dispose(): void {
      disposed = true
      byKey.forEach(closeEntry)
    }
  }
}

/** Wires backend runtime notifier, desktop window surface, and reveal/sleeping-mail relays. */
export function installBackendWindowRelays(deps: {
  readonly runtime: OrcaRuntimeService
  readonly coreIpcHost: BackendCoreIpcHost
  readonly callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
  readonly notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
  readonly applyStatusBarVisibility?: (next: BackendStatusBarVisibilitySnapshot) => void
  readonly syncLimitsWindows?: (main: RuntimeNotifierWindow | null, hasWindows: boolean) => void
  readonly setWindowSurface: (surface: BackendDesktopWindowSurface | null) => void
}) {
  const { runtime, coreIpcHost, callHost, notifyHost, setWindowSurface } = deps
  const { registrar } = coreIpcHost
  const loggedFailures = new Set<string>()
  let awaitingRestore = false
  let restoreFinished = false
  let detachSleepingMail: (() => void) | null = null
  let sleepingMailContents: object | null = null
  let disposed = false

  const dispatchHostSend = (
    senderId: number | null,
    channel: BackendWindowRelayBroadcastChannel | BackendWindowRelayWindowSendChannel,
    args: unknown[],
    tag: string
  ): void => {
    if (!disposed) {
      void callHost({ op: 'send', senderId, channel, args }).catch((err) => {
        const reason = errorMessage(err)
        const key = `${tag}:${reason}`
        if (!disposed && !loggedFailures.has(key)) {
          if (loggedFailures.size >= 256) {
            loggedFailures.clear()
          }
          loggedFailures.add(key)
          console.warn(`[backend-window-relay] Refused/failed (${reason}) for ${tag} on ${channel}`)
        }
      })
    }
  }

  const syncSleepingMail = (): void => {
    if (disposed) {
      return
    }
    const mainWin = awaitingRestore ? null : dir.live(dir.byKey.get(MAIN_WINDOW_KEY))?.window
    const next = mainWin?.webContents ?? null
    if (next === sleepingMailContents) {
      return
    }
    detachSleepingMail?.()
    detachSleepingMail = mainWin
      ? registerSleepingMailAvailability(mainWin, runtime.parts.resume, registrar)
      : null
    sleepingMailContents = next
  }

  const syncNotifier = (): void => {
    if (!disposed) {
      if (!awaitingRestore && dir.byKey.size > 0) {
        ensureProcessRuntimeNotifier(runtime, windowsPort)
      } else {
        clearProcessRuntimeNotifier(runtime)
      }
      deps.syncLimitsWindows?.(dir.byKey.get(MAIN_WINDOW_KEY)?.window ?? null, dir.byKey.size > 0)
      syncSleepingMail()
      if (!awaitingRestore) {
        reminder.sync()
      }
      resumeSyntheticTitleSpinnerTimer()
    }
  }

  const dir = createWindowDirectory(runtime, coreIpcHost, dispatchHostSend, syncNotifier)
  const liveRow = (id: number) => {
    const e = dir.live(dir.byId.get(id))
    return e && !e.row.crashed ? e.row : null
  }
  const fallbackFullWindow = () => dir.liveEntries()[0]?.window ?? null

  const windowsPort: RuntimeNotifierWindowsPort = {
    replySource: registrar,
    windowByKey: (key) => dir.live(dir.byKey.get(key))?.window ?? null,
    windowById: (id) => dir.live(dir.byId.get(id))?.window ?? null,
    fallbackFullWindow,
    sendToWindow: dir.sendToWindow,
    sendToAllFull: (channel, payload) => {
      const info = lookupWindowRelayChannel(channel)
      if ((info?.kind !== 'broadcast' && info?.kind !== 'new-broadcast') || !fallbackFullWindow()) {
        return false
      }
      dispatchHostSend(null, info.channel, payload === undefined ? [] : [payload], 'all-full')
      return true
    },
    raiseWindow: (window) => {
      const windowKey = dir.live(dir.entryOf.get(window))?.row.windowKey
      if (windowKey) {
        void notifyHost({ op: 'raiseWindow', windowKey })
      }
    }
  }

  const reminder = createStarNagWindows(dir, windowsPort)

  setWindowSurface({
    isWindowVisible(key) {
      const entry = dir.live(dir.byKey.get(key))
      const win = entry && !entry.row.crashed && entry.window
      return !!win && win.isVisible() && !win.isMinimized()
    },
    hasWindow: (id) => dir.live(dir.byId.get(id)) !== null,
    hasLiveRenderer: (id) => liveRow(id) !== null,
    windowIdOfKey: (key) => {
      const e = dir.live(dir.byKey.get(key))
      return e && (e.row.kind === 'main' || !e.row.crashed) ? e.row.windowId : null
    },
    rendererIdOfWindow: (id) => liveRow(id)?.rendererId ?? null,
    sendToWindow: (id, channel, payload) => {
      const win =
        !awaitingRestore && lookupWindowRelayChannel(channel)?.kind === 'window'
          ? dir.live(dir.byId.get(id))?.window
          : null
      return win ? dir.sendToWindow(win, channel, payload) : false
    },
    requestRenderer: <T extends RendererReply>(id: number, req: RendererRequest) => {
      const win =
        !awaitingRestore &&
        lookupWindowRelayChannel(req.channel)?.kind === 'window' &&
        lookupWindowRelayChannel(req.replyChannel)?.kind === 'notify'
          ? dir.live(dir.byId.get(id))?.window
          : null
      return win
        ? requestRendererReply<T>(win, {
            requestChannel: req.channel,
            replyChannel: req.replyChannel,
            replySource: registrar,
            payload: req.payload,
            timeoutMs: req.timeoutMs,
            timeoutError: req.timeoutMessage,
            signal: req.signal,
            abortError: req.abortMessage
          })
        : Promise.reject(new Error('renderer_unavailable'))
    }
  })

  setWorkspaceOwnerWindowResolver((worktreeId, ptyId) => {
    const windowKey =
      (ptyId ? runtime.parts.window.windowOwnership.groups.ownerOfPty(ptyId) : undefined) ??
      runtime.parts.window.windowOwnership.ownerOf(
        runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId)
      )
    const window = dir.live(dir.byKey.get(windowKey))?.window
    return window ? { windowKey, window } : null
  })

  const onVisibility = (_event: unknown, payload: unknown): void => {
    const parsed = disposed ? null : BackendWindowVisibilityStateSchema.safeParse(payload)
    if (!parsed?.success) {
      return
    }
    if (parsed.data.reconnected && !restoreFinished) {
      awaitingRestore = true
    }
    if (parsed.data.statusBarVisible) {
      deps.applyStatusBarVisibility?.(parsed.data.statusBarVisible)
    }
    dir.applyVisibility(parsed.data.windows, parsed.data.visible)
    syncNotifier()
  }
  registrar.on('window:visibility', onVisibility)

  return {
    moveWindows: { loaded: dir.loaded, all: dir.liveEntries, byKey: windowsPort.windowByKey },
    starNagWindows: reminder.windows,
    afterFirstWindow: reminder.afterFirstWindow,
    ensureRow: dir.ensureRow,
    onWindowLifecycle: dir.onLifecycle,
    onRestoreFinished(): void {
      if (!disposed) {
        restoreFinished = true
        awaitingRestore = false
        syncNotifier()
      }
    },
    onSenderCleanup: syncSleepingMail,
    dispose(): void {
      if (!disposed) {
        disposed = true
        registrar.removeListener('window:visibility', onVisibility)
        detachSleepingMail?.()
        setWindowSurface(null)
        setWorkspaceOwnerWindowResolver(null)
        clearProcessRuntimeNotifier(runtime)
        loggedFailures.clear()
        dir.dispose()
        deps.syncLimitsWindows?.(null, false)
      }
    }
  }
}

function createStarNagWindows(
  dir: ReturnType<typeof createWindowDirectory>,
  windowsPort: RuntimeNotifierWindowsPort
) {
  let startReminder: (() => void) | undefined
  let refreshRecorder: (() => void) | undefined
  const primary = () => {
    const entry = dir.byKey.get(MAIN_WINDOW_KEY)
    return entry && !entry.row.crashed ? entry : undefined
  }
  const recorder = () =>
    primary() ? undefined : dir.liveEntries().find((e) => e.row.kind !== 'main')
  const starNagWindows: StarNagWindows = {
    primaryId: () => primary()?.row.rendererId,
    show: (mode) => {
      const target = primary()
      return !!target && dir.sendToWindow(target.window, 'star-nag:show', { mode })
    },
    hide: () => windowsPort.sendToAllFull('star-nag:hide'),
    recorderId: () => recorder()?.row.rendererId,
    watchRecorder: (stop) => {
      let current = recorder()
      refreshRecorder = () => {
        const next = recorder()
        if (current !== next) {
          current?.notifications.send('star-nag:recorderChanged', false)
          current = next
          next?.notifications.send('star-nag:recorderChanged', true)
        }
        if (!next && ![...dir.byKey.values()].some((entry) => entry.row.kind !== 'main')) {
          stop()
        }
      }
      return () => {
        refreshRecorder = undefined
        current?.notifications.send('star-nag:recorderChanged', false)
      }
    }
  }

  return {
    windows: starNagWindows,
    afterFirstWindow(start: () => void) {
      startReminder = start
    },
    sync() {
      if (dir.byKey.size > 0 && startReminder) {
        startReminder()
        startReminder = undefined
      }
      refreshRecorder?.()
    }
  }
}
