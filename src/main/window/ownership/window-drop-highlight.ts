import { ipcMain, type IpcMainEvent } from 'electron'
import {
  parseWindowClaim,
  type WindowOwnershipSnapshot
} from '../../../shared/window-ownership/window-claims'
import { planWindowMoveAction } from '../../../shared/window-ownership/window-move-planner'
import {
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  OWNERSHIP_DROP_HIGHLIGHT_CHANNEL,
  type WindowDropHighlightAvailability,
  type WindowDropHighlightItem,
  type WindowDropHighlightRequest,
  type WindowDropHighlightState
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  appWindowByKey,
  isAppWindowRendererCrashed,
  isFullTrustWindowSender,
  onAppWindowsChanged,
  windowOfSender,
  type AppWindowEntry
} from '../app-window-registry'
import { resolveWindowDropTarget } from './window-drop-target'

export type ResolvedWindowDropHighlight = {
  readonly windowKey: string
  readonly state: WindowDropHighlightState
}
export type WindowDropHighlightCoordinatorCore = {
  currentClaimsSnapshot(): WindowOwnershipSnapshot
  isWindowClosing(windowKey: string): boolean
}
export type WindowDropHighlightCoordinator = {
  update(source: AppWindowEntry | null, request: WindowDropHighlightRequest): void
  clearFromSender(webContentsId: number): void
  dispose(): void
}
type ActiveWindowDropHighlight = {
  readonly sourceWebContentsId: number
  readonly targetWindowKey: string
  readonly state: WindowDropHighlightState
  readonly detachWatchers: () => void
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseAvailability(raw: unknown): WindowDropHighlightAvailability | null | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!isPlainObject(raw) || typeof raw.available !== 'boolean') {
    return null
  }
  const { available, allowReleaseWhenUnavailable: allowRelease, isBotHome } = raw
  if (
    (allowRelease !== undefined && typeof allowRelease !== 'boolean') ||
    (isBotHome !== undefined && typeof isBotHome !== 'boolean')
  ) {
    return null
  }
  return {
    available,
    ...(allowRelease ? { allowReleaseWhenUnavailable: true } : {}),
    ...(isBotHome ? { isBotHome: true } : {})
  }
}

export function parseWindowDropHighlightRequest(raw: unknown): WindowDropHighlightRequest | null {
  if (
    !isPlainObject(raw) ||
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y) ||
    !Array.isArray(raw.items)
  ) {
    return null
  }
  const items: WindowDropHighlightItem[] = []
  for (const entry of raw.items) {
    if (!isPlainObject(entry)) {
      return null
    }
    const claim = parseWindowClaim(entry.claim)
    if (!claim || claim.kind === 'group') {
      return null
    }
    const availability = parseAvailability(entry.availability)
    if (availability === null) {
      return null
    }
    items.push(availability ? { claim, availability } : { claim })
  }
  return { x: raw.x, y: raw.y, items }
}

/** Decide the target window highlight using the exact release hit-test and shared move planner. */
export function resolveWindowDropHighlight(args: {
  readonly source: AppWindowEntry
  readonly x: number
  readonly y: number
  readonly items: readonly WindowDropHighlightItem[]
  readonly snapshot: WindowOwnershipSnapshot
  readonly isWindowLive: (windowKey: string) => boolean
}): ResolvedWindowDropHighlight | null {
  const target = resolveWindowDropTarget(args.source, args.x, args.y)
  if (!target || target === args.source.windowKey) {
    return null
  }
  if (args.items.length === 0) {
    return { windowKey: target, state: 'refused' }
  }
  for (const item of args.items) {
    const action = planWindowMoveAction(
      {
        item: item.claim,
        windows: args.snapshot.claims,
        ownerByWorkspace: args.snapshot.ownerByWorkspace,
        releaseOwnerByWorkspace: args.snapshot.releaseOwnerByWorkspace,
        availability: item.availability,
        isWindowLive: args.isWindowLive
      },
      target,
      { sourceWindowKey: args.source.windowKey }
    )
    if (action.action === 'refuse') {
      return { windowKey: target, state: 'refused' }
    }
  }
  return { windowKey: target, state: 'allowed' }
}

export function createWindowDropHighlightCoordinator(deps: {
  readonly core: WindowDropHighlightCoordinatorCore
}): WindowDropHighlightCoordinator {
  const { core } = deps
  let active: ActiveWindowDropHighlight | null = null

  const isWindowLive = (windowKey: string): boolean => {
    const entry = appWindowByKey(windowKey)
    return entry !== null && !isAppWindowRendererCrashed(entry) && !core.isWindowClosing(windowKey)
  }

  const sendState = (windowKey: string, state: WindowDropHighlightState | null): void => {
    const entry = appWindowByKey(windowKey)
    if (!entry || isAppWindowRendererCrashed(entry)) {
      return
    }
    try {
      entry.window.webContents.send(OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL, state)
    } catch {
      // Ignore send to a closing or disposing window.
    }
  }

  const clearActive = (notifyTarget: boolean): void => {
    if (!active) {
      return
    }
    const previous = active
    active = null
    previous.detachWatchers()
    if (notifyTarget) {
      sendState(previous.targetWindowKey, null)
    }
  }

  const attachWatchers = (source: AppWindowEntry, target: AppWindowEntry): (() => void) => {
    const cleanups: (() => void)[] = []
    const onSourceGone = (): void => clearActive(true)
    const onTargetGone = (): void => clearActive(false)
    const onSourceNavigate = (
      _event: unknown,
      _url: string,
      isInPlace: boolean,
      isMainFrame: boolean
    ): void => {
      if (isMainFrame && !isInPlace) {
        clearActive(true)
      }
    }

    const bind = (entry: AppWindowEntry, onGone: () => void, watchMinimize: boolean): void => {
      const { window: win } = entry
      const contents = win.webContents
      if (typeof win.once === 'function') {
        win.once('closed', onGone)
        cleanups.push(() => win.off?.('closed', onGone))
        if (watchMinimize) {
          win.once('minimize', onSourceGone)
          cleanups.push(() => win.off?.('minimize', onSourceGone))
        }
      }
      if (typeof contents.once === 'function') {
        contents.once('destroyed', onGone)
        contents.once('render-process-gone', onGone)
        cleanups.push(() => {
          contents.off?.('destroyed', onGone)
          contents.off?.('render-process-gone', onGone)
        })
      }
    }

    bind(source, onSourceGone, false)
    bind(target, onTargetGone, true)
    if (typeof source.window.webContents.on === 'function') {
      source.window.webContents.on('did-start-navigation', onSourceNavigate)
      cleanups.push(() => source.window.webContents.off?.('did-start-navigation', onSourceNavigate))
    }

    return () => {
      for (const cleanup of cleanups) {
        cleanup()
      }
    }
  }

  const unsubscribeRegistry = onAppWindowsChanged((event) => {
    if (!active || event.type !== 'unregistered') {
      return
    }
    if (event.entry.webContentsId === active.sourceWebContentsId) {
      clearActive(true)
    } else if (event.entry.windowKey === active.targetWindowKey) {
      clearActive(false)
    }
  })

  return {
    update: (source, request) => {
      if (!source || isAppWindowRendererCrashed(source)) {
        clearActive(true)
        return
      }
      const next = resolveWindowDropHighlight({
        source,
        x: request.x,
        y: request.y,
        items: request.items,
        snapshot: core.currentClaimsSnapshot(),
        isWindowLive
      })
      if (!next) {
        clearActive(true)
        return
      }
      if (
        active &&
        active.sourceWebContentsId === source.webContentsId &&
        active.targetWindowKey === next.windowKey &&
        active.state === next.state
      ) {
        return
      }
      const targetEntry = appWindowByKey(next.windowKey)
      if (!targetEntry || isAppWindowRendererCrashed(targetEntry)) {
        clearActive(true)
        return
      }
      if (active) {
        const previousTarget = active.targetWindowKey
        active.detachWatchers()
        active = null
        if (previousTarget !== next.windowKey) {
          sendState(previousTarget, null)
        }
      }
      active = {
        sourceWebContentsId: source.webContentsId,
        targetWindowKey: next.windowKey,
        state: next.state,
        detachWatchers: attachWatchers(source, targetEntry)
      }
      sendState(next.windowKey, next.state)
    },
    clearFromSender: (webContentsId) => {
      if (active?.sourceWebContentsId === webContentsId) {
        clearActive(true)
      }
    },
    dispose: () => {
      unsubscribeRegistry()
      clearActive(true)
    }
  }
}

export function registerWindowDropHighlightIpc(
  core: WindowDropHighlightCoordinatorCore
): () => void {
  const coordinator = createWindowDropHighlightCoordinator({ core })
  const onDropHighlight = (event: IpcMainEvent, raw: unknown): void => {
    if (!isFullTrustWindowSender(event.sender)) {
      return
    }
    if (raw === null) {
      coordinator.clearFromSender(event.sender.id)
      return
    }
    const request = parseWindowDropHighlightRequest(raw)
    if (!request) {
      return
    }
    coordinator.update(windowOfSender(event.sender), request)
  }
  ipcMain.removeAllListeners(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL)
  ipcMain.on(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
  return () => {
    coordinator.dispose()
    ipcMain.removeListener(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
  }
}
