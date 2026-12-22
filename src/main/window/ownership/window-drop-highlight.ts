import { ipcMain, type IpcMainEvent } from 'electron'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { shareIdOfSharedHostId } from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { planTabDrop } from '../../../shared/window-ownership/tab-window-destinations'
import { planWindowMoveAction } from '../../../shared/window-ownership/window-move-planner'
import {
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  OWNERSHIP_DROP_HIGHLIGHT_CHANNEL,
  type WindowDropHighlight,
  type WindowDropHighlightItem,
  type WindowDropHighlightRequest,
  type WindowDropLabel,
  type WindowDropTab
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  appWindowByKey,
  isAppWindowRendererCrashed,
  isFullTrustWindowSender,
  onAppWindowsChanged,
  windowOfSender,
  type AppWindowEntry
} from '../app-window-registry'
import type { FloatingDragRowView } from './floating-drag-row-window'
import { parseWindowDropHighlightRequest } from './window-drop-highlight-request'
import { resolveWindowDropTarget } from './window-drop-target'

type HighlightCore = {
  currentClaimsSnapshot(): WindowOwnershipSnapshot
  isWindowClosing(windowKey: string): boolean
  isTransferring(ws: WorkspaceIdentity): boolean
}

type ActiveHighlight = {
  readonly sourceWebContentsId: number
  readonly sourceWindowKey: string
  readonly targetWindowKey: string
  readonly state: WindowDropHighlight['state']
  readonly label?: WindowDropLabel
  readonly nameWithheld: boolean
  readonly detachWatchers: () => void
}

type DragSession = {
  readonly sourceWebContentsId: number
  readonly items: readonly WindowDropHighlightItem[] | WindowDropTab
  readonly label?: WindowDropLabel
}

/** Null draws nothing: a tab let go there opens a window of its own instead. */
function evaluateTargetHighlight(args: {
  readonly sourceWindowKey: string
  readonly targetWindowKey: string
  readonly items: readonly WindowDropHighlightItem[] | WindowDropTab
  readonly snapshot: WindowOwnershipSnapshot
  readonly isWindowLive: (windowKey: string) => boolean
  readonly isTransferring: HighlightCore['isTransferring']
}): WindowDropHighlight['state'] | null {
  if ('workspaceKey' in args.items) {
    if (args.isTransferring(workspaceIdentityOf(args.items.hostId, args.items.workspaceKey))) {
      return 'refused'
    }
    const plan = planTabDrop(args.snapshot, args.items, args.sourceWindowKey, args.targetWindowKey)
    if (plan === 'new-window') {
      return null
    }
    return plan === 'move' && args.isWindowLive(args.targetWindowKey) ? 'allowed' : 'refused'
  }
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

/** A window holding a bot shared with other people is never told the name of what is dragged. */
function holdsSharedBot(windowKey: string, { claims }: WindowOwnershipSnapshot): boolean {
  return claims.some(
    (held) =>
      held.windowKey === windowKey &&
      held.claims.some((claim) => shareIdOfSharedHostId(claim.hostId) !== null)
  )
}

export function createWindowDropHighlightCoordinator(deps: {
  readonly core: HighlightCore
  readonly floatingRow?: FloatingDragRowView
}) {
  const { core, floatingRow } = deps
  let active: ActiveHighlight | null = null
  let session: DragSession | null = null

  const isWindowLive = (windowKey: string): boolean => {
    const entry = appWindowByKey(windowKey)
    return entry !== null && !isAppWindowRendererCrashed(entry) && !core.isWindowClosing(windowKey)
  }

  const evaluate = (
    sourceWindowKey: string,
    targetWindowKey: string,
    items: DragSession['items']
  ): WindowDropHighlight['state'] | null =>
    evaluateTargetHighlight({
      sourceWindowKey,
      targetWindowKey,
      items,
      snapshot: core.currentClaimsSnapshot(),
      isWindowLive,
      isTransferring: core.isTransferring
    })

  const sendState = (windowKey: string, highlight: WindowDropHighlight | null): void => {
    const entry = appWindowByKey(windowKey)
    if (!entry || isAppWindowRendererCrashed(entry)) {
      return
    }
    try {
      entry.window.webContents.send(OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL, highlight)
    } catch (error) {
      console.warn('[drop-highlight] could not reach the target window:', error)
    }
  }

  // While the dragged row itself is visible, the target draws only its outline.
  const showActive = ({ sourceWebContentsId, targetWindowKey, state, label }: ActiveHighlight) => {
    const rowShown = floatingRow?.isShownFor(sourceWebContentsId)
    // Decided again on every send: the target may have got a shared bot since the last one.
    const named =
      state === 'allowed' && label && !holdsSharedBot(targetWindowKey, core.currentClaimsSnapshot())
    sendState(
      targetWindowKey,
      rowShown ? { state, rowShown } : named ? { state, label } : { state }
    )
    floatingRow?.setRefused(sourceWebContentsId, state === 'refused')
  }

  const clearActive = (notifyTarget: boolean): void => {
    if (!active) {
      return
    }
    const previous = active
    active = null
    previous.detachWatchers()
    floatingRow?.setRefused(previous.sourceWebContentsId, false)
    if (notifyTarget) {
      sendState(previous.targetWindowKey, null)
    }
  }

  const endDragFrom = (webContentsId: number): void => {
    if (session?.sourceWebContentsId === webContentsId) {
      session = null
    }
    if (active?.sourceWebContentsId === webContentsId) {
      clearActive(true)
    }
  }

  // Close/destroy are already tracked via onAppWindowsChanged; only watch crashes and target minimize here.
  const attachWatchers = (source: AppWindowEntry, target: AppWindowEntry): (() => void) => {
    const onSourceGone = (): void => endDragFrom(source.webContentsId)
    const onTargetGone = (): void => clearActive(false)
    const onTargetMinimized = (): void => clearActive(true)
    // A closed window throws when asked for its webContents, so detaching can't look them up again.
    const sourceContents = source.window.webContents
    const targetContents = target.window.webContents
    sourceContents.once('render-process-gone', onSourceGone)
    targetContents.once('render-process-gone', onTargetGone)
    target.window.once?.('minimize', onTargetMinimized)
    return () => {
      sourceContents.off('render-process-gone', onSourceGone)
      targetContents.off('render-process-gone', onTargetGone)
      target.window.off?.('minimize', onTargetMinimized)
    }
  }

  const unsubscribeRegistry = onAppWindowsChanged((event) => {
    if (event.type !== 'unregistered') {
      return
    }
    endDragFrom(event.entry.webContentsId)
    if (active?.targetWindowKey === event.entry.windowKey) {
      clearActive(false)
    }
  })

  const unsubscribeRow = floatingRow?.onShownChanged(() => {
    if (!active) {
      return
    }
    // The target may have stopped taking the item since the last move, and may now be sent its name.
    const items =
      session?.sourceWebContentsId === active.sourceWebContentsId ? session.items : undefined
    const state = items && evaluate(active.sourceWindowKey, active.targetWindowKey, items)
    if (state) {
      active = { ...active, state }
      showActive(active)
    } else {
      clearActive(true)
    }
  })

  return {
    update: (source: AppWindowEntry | null, request: WindowDropHighlightRequest): void => {
      if (!source || isAppWindowRendererCrashed(source)) {
        session = null
        clearActive(true)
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
      const state = evaluate(source.windowKey, target, items)
      if (!state) {
        clearActive(true)
        return
      }
      const nameWithheld = holdsSharedBot(target, core.currentClaimsSnapshot())
      if (
        active?.sourceWebContentsId === source.webContentsId &&
        active.targetWindowKey === target &&
        active.state === state &&
        active.nameWithheld === nameWithheld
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
      active = {
        sourceWebContentsId: source.webContentsId,
        sourceWindowKey: source.windowKey,
        targetWindowKey: target,
        state,
        label: session?.label,
        nameWithheld,
        detachWatchers: attachWatchers(source, targetEntry)
      }
      showActive(active)
    },
    clearFromSender: endDragFrom,
    dispose: (): void => {
      unsubscribeRegistry()
      unsubscribeRow?.()
      session = null
      clearActive(true)
    }
  }
}

export function registerWindowDropHighlightIpc(
  core: HighlightCore,
  floatingRow?: FloatingDragRowView
): () => void {
  const coordinator = createWindowDropHighlightCoordinator({ core, floatingRow })
  const onDropHighlight = (event: IpcMainEvent, raw: unknown): void => {
    if (!isFullTrustWindowSender(event.sender)) {
      return
    }
    // An outline is never worth the app: an error here would otherwise quit Orca.
    try {
      if (raw === null) {
        coordinator.clearFromSender(event.sender.id)
        return
      }
      const request = parseWindowDropHighlightRequest(raw)
      if (request) {
        coordinator.update(windowOfSender(event.sender), request)
      }
    } catch (error) {
      console.error('[drop-highlight] could not update the outline:', error)
    }
  }
  ipcMain.removeAllListeners(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL)
  ipcMain.on(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
  return () => {
    coordinator.dispose()
    ipcMain.removeListener(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
  }
}
