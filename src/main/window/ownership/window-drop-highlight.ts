import { ipcMain, type IpcMainEvent } from 'electron'
import {
  parseWindowClaim,
  type WindowOwnershipSnapshot
} from '../../../shared/window-ownership/window-claims'
import { planWindowMoveAction } from '../../../shared/window-ownership/window-move-planner'
import {
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  OWNERSHIP_DROP_HIGHLIGHT_CHANNEL,
  WINDOW_DROP_LABEL_MAX_CHARS,
  type WindowDropHighlight,
  type WindowDropHighlightItem,
  type WindowDropHighlightRequest,
  type WindowDropLabel,
  type WindowMovePlanAvailability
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
  readonly highlight: WindowDropHighlight
  readonly detachWatchers: () => void
}

type DragSession = {
  readonly sourceWebContentsId: number
  readonly items: readonly WindowDropHighlightItem[]
  readonly label?: WindowDropLabel
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function parseWindowDropLabel(raw: unknown): WindowDropLabel | null {
  if (!isRecord(raw)) {
    return null
  }
  if (raw.kind === 'name') {
    const name = raw.name
    return typeof name === 'string' && name && name.length <= WINDOW_DROP_LABEL_MAX_CHARS
      ? { kind: 'name', name }
      : null
  }
  const { of, count } = raw
  return raw.kind === 'count' &&
    (of === 'bots' || of === 'workspaces' || of === 'items') &&
    typeof count === 'number' &&
    Number.isInteger(count) &&
    count > 1
    ? { kind: 'count', of, count }
    : null
}

export function parseWindowDropHighlightRequest(raw: unknown): WindowDropHighlightRequest | null {
  if (
    !isRecord(raw) ||
    typeof raw.x !== 'number' ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== 'number' ||
    !Number.isFinite(raw.y)
  ) {
    return null
  }
  if (raw.items === undefined) {
    return { x: raw.x, y: raw.y }
  }
  if (!Array.isArray(raw.items)) {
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
    let availability: WindowMovePlanAvailability | undefined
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
  const label = parseWindowDropLabel(raw.label)
  return { x: raw.x, y: raw.y, items, ...(label ? { label } : {}) }
}

function evaluateTargetHighlight(args: {
  readonly sourceWindowKey: string
  readonly targetWindowKey: string
  readonly items: readonly WindowDropHighlightItem[]
  readonly snapshot: WindowOwnershipSnapshot
  readonly isWindowLive: (windowKey: string) => boolean
}): WindowDropHighlight['state'] {
  if (args.items.length === 0) {
    return 'refused'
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
      args.targetWindowKey,
      { sourceWindowKey: args.sourceWindowKey }
    )
    if (action.action === 'refuse') {
      return 'refused'
    }
  }
  return 'allowed'
}

export function createWindowDropHighlightCoordinator(deps: { readonly core: HighlightCore }) {
  const { core } = deps
  let active: ActiveHighlight | null = null
  let session: DragSession | null = null

  const isWindowLive = (windowKey: string): boolean => {
    const entry = appWindowByKey(windowKey)
    return entry !== null && !isAppWindowRendererCrashed(entry) && !core.isWindowClosing(windowKey)
  }

  const sendState = (windowKey: string, highlight: WindowDropHighlight | null): void => {
    const entry = appWindowByKey(windowKey)
    if (!entry || isAppWindowRendererCrashed(entry)) {
      return
    }
    try {
      entry.window.webContents.send(OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL, highlight)
    } catch {}
  }

  const clearActive = (notifyTarget: boolean, clearSession = false): void => {
    if (clearSession) {
      session = null
    }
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
    const onSourceGone = (): void => clearActive(true, true)
    const onTargetGone = (): void => clearActive(false)
    const onTargetMinimized = (): void => clearActive(true)
    source.window.webContents.once?.('render-process-gone', onSourceGone)
    target.window.webContents.once?.('render-process-gone', onTargetGone)
    target.window.once?.('minimize', onTargetMinimized)
    return () => {
      source.window.webContents.off?.('render-process-gone', onSourceGone)
      target.window.webContents.off?.('render-process-gone', onTargetGone)
      target.window.off?.('minimize', onTargetMinimized)
    }
  }

  const unsubscribeRegistry = onAppWindowsChanged((event) => {
    if (event.type !== 'unregistered') {
      return
    }
    if (session?.sourceWebContentsId === event.entry.webContentsId) {
      session = null
    }
    if (active?.sourceWebContentsId === event.entry.webContentsId) {
      clearActive(true, true)
    } else if (active?.targetWindowKey === event.entry.windowKey) {
      clearActive(false)
    }
  })

  return {
    update: (source: AppWindowEntry | null, request: WindowDropHighlightRequest): void => {
      if (!source || isAppWindowRendererCrashed(source)) {
        clearActive(true, true)
        return
      }
      if (request.items !== undefined) {
        session = {
          sourceWebContentsId: source.webContentsId,
          items: request.items,
          label: request.label
        }
      }
      const items =
        session?.sourceWebContentsId === source.webContentsId ? session.items : undefined
      if (!items) {
        clearActive(true)
        return
      }
      const target = resolveWindowDropTarget(source, request.x, request.y)
      if (!target || target === source.windowKey) {
        clearActive(true)
        return
      }
      const state = evaluateTargetHighlight({
        sourceWindowKey: source.windowKey,
        targetWindowKey: target,
        items,
        snapshot: core.currentClaimsSnapshot(),
        isWindowLive
      })
      if (
        active?.sourceWebContentsId === source.webContentsId &&
        active.targetWindowKey === target &&
        active.highlight.state === state
      ) {
        return
      }
      const targetEntry = appWindowByKey(target)
      if (!targetEntry || isAppWindowRendererCrashed(targetEntry)) {
        clearActive(true)
        return
      }
      const previousTarget = active?.targetWindowKey
      active?.detachWatchers()
      active = null
      if (previousTarget && previousTarget !== target) {
        sendState(previousTarget, null)
      }
      const highlight: WindowDropHighlight =
        state === 'refused' ? { state } : { state, label: session?.label }
      active = {
        sourceWebContentsId: source.webContentsId,
        targetWindowKey: target,
        highlight,
        detachWatchers: attachWatchers(source, targetEntry)
      }
      sendState(target, highlight)
    },
    clearFromSender: (webContentsId: number): void => {
      if (session?.sourceWebContentsId === webContentsId) {
        session = null
      }
      if (active?.sourceWebContentsId === webContentsId) {
        clearActive(true)
      }
    },
    dispose: (): void => {
      unsubscribeRegistry()
      clearActive(true, true)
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
