import { ipcMain, type IpcMainEvent } from 'electron'
import type {
  WindowOwnershipSnapshot,
  WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import type { FloatingRowOutcome } from '#shared/window-ownership/floating-drag-row-contract'
import { shareIdOfSharedHostId } from '#shared/workspace/identity/shared-folder-workspace-id'
import {
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  OWNERSHIP_DROP_HIGHLIGHT_CHANNEL,
  OWNERSHIP_TAB_SPOT_CHANNEL,
  type WindowDropHighlight,
  type WindowDropHighlightItem,
  type WindowDropHighlightRequest,
  type WindowDropLabel,
  type WindowDropTab
} from '#shared/window-ownership/window-ownership-contracts'
import {
  appWindowByKey,
  isAppWindowRendererCrashed,
  isFullTrustWindowSender,
  onAppWindowsChanged,
  windowOfSender,
  type AppWindowEntry
} from '../app-window-registry'
import type { FloatingDragRowView } from './floating-drag-row-window'
import {
  parseWindowDropHighlightRequest,
  parseWindowDropTab
} from './window-drop-highlight-request'
import { canOpenOwnWindow, evaluateTargetHighlight } from './window-drop-highlight-state'
import { createTabSpotQuestions } from './window-tab-spot'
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
  readonly tabSpots?: Pick<ReturnType<typeof createTabSpotQuestions>, 'ask' | 'clear'>
}) {
  const { core, floatingRow, tabSpots } = deps
  let active: ActiveHighlight | null = null
  let session: DragSession | null = null
  /** What `active` was planned for; null once the claims behind it changed. */
  let plannedItems: DragSession['items'] | null = null
  /** Kept while over the desktop: planning thousands of items on every move is slow. */
  let desktopPlan: { items: DragSession['items']; opens: boolean } | null = null

  const isWindowLive = (windowKey: string): boolean => {
    const entry = appWindowByKey(windowKey)
    return entry !== null && !isAppWindowRendererCrashed(entry) && !core.isWindowClosing(windowKey)
  }

  const evaluate = (
    sourceWindowKey: string,
    targetWindowKey: string,
    items: DragSession['items']
  ): WindowDropHighlight['state'] =>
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
    floatingRow?.setOutcome(sourceWebContentsId, state === 'refused' ? 'refused' : 'moves')
  }

  const clearSpot = (windowKey: string): void => {
    const entry = appWindowByKey(windowKey)
    if (entry) {
      tabSpots?.clear(entry)
    }
  }

  let lastSpotAsked = 0

  /** The window's rows and strips are finer than its outline, so every move asks again. */
  const followSpot = (request: WindowDropHighlightRequest, items: DragSession['items']): void => {
    const asked = active
    const target = asked && appWindowByKey(asked.targetWindowKey)
    if (!asked || !target || !('workspaceKey' in items) || !items.canChangeWorkspace) {
      return
    }
    const asking = ++lastSpotAsked
    void tabSpots?.ask(target, request, items).then((spot) => {
      if (asking !== lastSpotAsked) {
        return
      }
      if (active?.targetWindowKey === asked.targetWindowKey && session?.items === items) {
        floatingRow?.setOutcome(
          asked.sourceWebContentsId,
          spot || active.state === 'allowed' ? 'moves' : 'refused'
        )
      }
    })
  }

  const clearActive = (notifyTarget: boolean): void => {
    if (!active) {
      return
    }
    const previous = active
    active = null
    previous.detachWatchers()
    floatingRow?.setOutcome(previous.sourceWebContentsId, 'moves')
    if (notifyTarget) {
      sendState(previous.targetWindowKey, null)
      clearSpot(previous.targetWindowKey)
    }
  }

  const endDragFrom = (webContentsId: number): void => {
    if (session?.sourceWebContentsId === webContentsId) {
      session = null
    }
    if (active?.sourceWebContentsId === webContentsId) {
      clearActive(true)
    }
    desktopPlan = null
    floatingRow?.setOutcome(webContentsId, 'moves')
  }

  const desktopOutcome = (
    sourceWindowKey: string,
    items: DragSession['items'],
    detaches: boolean
  ): FloatingRowOutcome => {
    // As above, nothing signals the end of a tab's transfer.
    if (desktopPlan?.items !== items || 'workspaceKey' in items) {
      const { isTransferring } = core
      const snapshot = core.currentClaimsSnapshot()
      const opens = canOpenOwnWindow({ sourceWindowKey, items, snapshot, isTransferring })
      desktopPlan = { items, opens }
    }
    return !desktopPlan.opens ? 'refused' : detaches ? 'moves' : 'returns'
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
    if (items) {
      const state = evaluate(active.sourceWindowKey, active.targetWindowKey, items)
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
        floatingRow?.setOutcome(
          source.webContentsId,
          // Its own window stands for one that can't take it, or for two where neither is surely on top.
          target ? 'refused' : desktopOutcome(source.windowKey, items, request.detaches)
        )
        return
      }
      const sameTarget =
        active?.sourceWebContentsId === source.webContentsId && active.targetWindowKey === target
      if (sameTarget) {
        followSpot(request, items)
      }
      if (sameTarget && plannedItems === items && isWindowLive(target)) {
        return
      }
      const state = evaluate(source.windowKey, target, items)
      // Neither a closing window nor a tab's transfer signals that its answer changed.
      plannedItems = isWindowLive(target) && !('workspaceKey' in items) ? items : null
      const nameWithheld = holdsSharedBot(target, core.currentClaimsSnapshot())
      if (sameTarget && active?.state === state && active.nameWithheld === nameWithheld) {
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
        clearSpot(previousTarget)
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
      if (!sameTarget) {
        followSpot(request, items)
      }
    },
    clearFromSender: endDragFrom,
    claimsChanged: (): void => {
      plannedItems = null
      desktopPlan = null
    },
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
): { readonly claimsChanged: () => void; readonly dispose: () => void } {
  const tabSpots = createTabSpotQuestions()
  const coordinator = createWindowDropHighlightCoordinator({ core, floatingRow, tabSpots })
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
  ipcMain.removeHandler(OWNERSHIP_TAB_SPOT_CHANNEL)
  ipcMain.handle(OWNERSHIP_TAB_SPOT_CHANNEL, async (event, x: number, y: number, raw: unknown) => {
    const source = isFullTrustWindowSender(event.sender) ? windowOfSender(event.sender) : null
    const tab = parseWindowDropTab(raw)
    const key = source && tab?.canChangeWorkspace ? resolveWindowDropTarget(source, x, y) : null
    const target = key && key !== source?.windowKey ? appWindowByKey(key) : null
    if (!target || !tab) {
      return null
    }
    // Asked afresh: the last hover answer can be older than the release.
    const spot = await tabSpots.ask(target, { x, y }, tab, true)
    tabSpots.clear(target)
    return spot
  })
  return {
    claimsChanged: coordinator.claimsChanged,
    dispose: () => {
      coordinator.dispose()
      tabSpots.dispose()
      ipcMain.removeHandler(OWNERSHIP_TAB_SPOT_CHANNEL)
      ipcMain.removeListener(OWNERSHIP_DROP_HIGHLIGHT_CHANNEL, onDropHighlight)
    }
  }
}
