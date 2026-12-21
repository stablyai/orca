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

type HighlightCore = {
  currentClaimsSnapshot(): WindowOwnershipSnapshot
  isWindowClosing(windowKey: string): boolean
}

type ActiveHighlight = {
  readonly sourceWebContentsId: number
  readonly targetWindowKey: string
  readonly state: WindowDropHighlightState
  readonly detachWatchers: () => void
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseWindowDropHighlightRequest(raw: unknown): WindowDropHighlightRequest | null {
  if (
    !isRecord(raw) ||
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
    if (!isRecord(entry)) {
      return null
    }
    const claim = parseWindowClaim(entry.claim)
    if (!claim || claim.kind === 'group') {
      return null
    }
    let availability: WindowDropHighlightAvailability | undefined
    if (entry.availability !== undefined) {
      const a = entry.availability
      if (
        !isRecord(a) ||
        typeof a.available !== 'boolean' ||
        (a.allowReleaseWhenUnavailable !== undefined &&
          typeof a.allowReleaseWhenUnavailable !== 'boolean') ||
        (a.isBotHome !== undefined && typeof a.isBotHome !== 'boolean')
      ) {
        return null
      }
      availability = {
        available: a.available,
        ...(a.allowReleaseWhenUnavailable ? { allowReleaseWhenUnavailable: true } : {}),
        ...(a.isBotHome ? { isBotHome: true } : {})
      }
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
}): { readonly windowKey: string; readonly state: WindowDropHighlightState } | null {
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

export function createWindowDropHighlightCoordinator(deps: { readonly core: HighlightCore }) {
  const { core } = deps
  let active: ActiveHighlight | null = null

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
    } catch {}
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

  // Close/destroy are already tracked via onAppWindowsChanged; only watch crashes and target minimize here.
  const attachWatchers = (source: AppWindowEntry, target: AppWindowEntry): (() => void) => {
    const onSourceGone = (): void => clearActive(true)
    const onTargetGone = (): void => clearActive(false)
    const srcWc = source.window.webContents
    const tgtWc = target.window.webContents
    srcWc.once?.('render-process-gone', onSourceGone)
    tgtWc.once?.('render-process-gone', onTargetGone)
    target.window.once?.('minimize', onSourceGone)
    return () => {
      srcWc.off?.('render-process-gone', onSourceGone)
      tgtWc.off?.('render-process-gone', onTargetGone)
      target.window.off?.('minimize', onSourceGone)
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
    update: (source: AppWindowEntry | null, request: WindowDropHighlightRequest): void => {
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
        active?.sourceWebContentsId === source.webContentsId &&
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
      const previousTarget = active?.targetWindowKey
      active?.detachWatchers()
      active = null
      if (previousTarget && previousTarget !== next.windowKey) {
        sendState(previousTarget, null)
      }
      active = {
        sourceWebContentsId: source.webContentsId,
        targetWindowKey: next.windowKey,
        state: next.state,
        detachWatchers: attachWatchers(source, targetEntry)
      }
      sendState(next.windowKey, next.state)
    },
    clearFromSender: (webContentsId: number): void => {
      if (active?.sourceWebContentsId === webContentsId) {
        clearActive(true)
      }
    },
    dispose: (): void => {
      unsubscribeRegistry()
      clearActive(true)
    }
  }
}

export function registerWindowDropHighlightIpc(core: HighlightCore): () => void {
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
    if (request) {
      coordinator.update(windowOfSender(event.sender), request)
    }
  }
  ipcMain.removeAllListeners(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL)
  ipcMain.on(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
  return () => {
    coordinator.dispose()
    ipcMain.removeListener(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
  }
}
