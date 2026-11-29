// Main writes/starts splits under the window pane ID; local splits draw ahead under a pane-tree hold and attach once main binds the terminal.
import type { TerminalPaneSplitSource } from '../../../../../../shared/feature-education/feature-education-telemetry'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { mintStablePaneId } from '@/lib/pane-manager/pane-layout/mint-stable-pane-id'
import { callLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-call'
import { refusalActsAsToday } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { expectPaneToMountUnfocused } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { holdTabPaneTree } from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import {
  clearWindowTabMark,
  markWindowTabStarting
} from '@/store/terminals/tabs/creation/window-tab-start-in-main'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalPaneStart } from '@/store/terminals/terminal-state'
import { useAppStore } from '@/store/index'
import { recordCreatedTerminalPaneSplit } from './terminal-pane-split-completion'

export type SplitInMainRequest = {
  worktreeId: string
  tabId: string
  sourceLeafId: string
  direction: 'vertical' | 'horizontal'
  cwd?: string | Promise<string>
  initialSize?: { cols: number; rows: number }
  command?: string
  env?: Record<string, string>
  /** The user's split; startup splits record no interaction. */
  telemetry?: { source: TerminalPaneSplitSource }
  /** Focus stays on the source pane when the new pane mounts, as a startup split's does. */
  keepSourceFocused?: true
  /** Draw the split pane immediately under `leafId` while main starts its terminal; false falls back to main's split. */
  drawAhead?: (leafId: string) => boolean
}

type TerminalSplitReply = { frameSeq?: number }

/** In-flight splits by new leaf id so an immediate split of a drawn-ahead pane waits for its parent's admission. */
const pendingSplitByLeafId = new Map<string, Promise<void>>()

/** Ask main; paired/twin refusals delegate to the caller’s window split path. */
export function splitPaneInMain(request: SplitInMainRequest, asToday: () => void): boolean {
  if (runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), request.worktreeId)) {
    return false
  }
  sendPaneSplit(
    { kind: 'local' },
    request,
    request.tabId,
    (message, drewAhead) => {
      if (
        message === 'host_not_owned' &&
        refusalActsAsToday(useAppStore.getState(), request.worktreeId, 'host_not_owned')
      ) {
        if (!drewAhead) {
          asToday()
        }
        return true
      }
      return false
    },
    true
  )
  return true
}

/** For unbound panes in server-framed workspaces, paired main writes/starts the split and frames draw it; otherwise return false. */
export function splitServerPane(request: SplitInMainRequest): boolean {
  const environmentId = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), request.worktreeId)
  const route = environmentId ? serverLayoutApplyRoute(environmentId, request.worktreeId) : null
  const serverTabId = route?.serverTabId(request.tabId)
  if (!route || !serverTabId) {
    return false
  }
  sendPaneSplit(
    { kind: 'environment', environmentId: route.environmentId },
    request,
    serverTabId,
    () => false,
    false
  )
  return true
}

/** Release the drawn-ahead starting mark once main's binding lands in the store or the pane leaves the layout. */
function releaseSplitMarkOnceDrawn(tabId: string, leafId: string, mark: TerminalPaneStart): void {
  const paneKey = makePaneKey(tabId, leafId)
  const settled = (state: ReturnType<typeof useAppStore.getState>): boolean => {
    const layout = state.terminalLayoutsByTabId[tabId]
    return (
      state.terminalPaneStartsByPaneKey[paneKey] !== mark ||
      Boolean(layout?.ptyIdsByLeafId?.[leafId]) ||
      !layout ||
      !collectLeafIds(layout.root).includes(leafId)
    )
  }
  if (settled(useAppStore.getState())) {
    clearWindowTabMark(useAppStore, paneKey, mark)
    return
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (settled(state)) {
      unsubscribe()
      clearWindowTabMark(useAppStore, paneKey, mark)
    }
  })
}

/** Replace a drawn-ahead starting mark with failure so the pane never spawns locally; drop it if frames remove the pane. */
function failDrawnAheadSplitMark(
  tabId: string,
  leafId: string,
  mark: TerminalPaneStart,
  reason: string
): void {
  const paneKey = makePaneKey(tabId, leafId)
  const starts = useAppStore.getState().terminalPaneStartsByPaneKey
  if (starts[paneKey] !== mark) {
    return
  }
  const failed: TerminalPaneStart = { status: 'failed', reason }
  useAppStore.setState({ terminalPaneStartsByPaneKey: { ...starts, [paneKey]: failed } })
  const gone = (state: ReturnType<typeof useAppStore.getState>): boolean => {
    const layout = state.terminalLayoutsByTabId[tabId]
    return (
      state.terminalPaneStartsByPaneKey[paneKey] !== failed ||
      !layout ||
      !collectLeafIds(layout.root).includes(leafId)
    )
  }
  if (gone(useAppStore.getState())) {
    clearWindowTabMark(useAppStore, paneKey, failed)
    return
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (gone(state)) {
      unsubscribe()
      clearWindowTabMark(useAppStore, paneKey, failed)
    }
  })
}

function isLeafInStore(tabId: string, leafId: string): boolean {
  const layout = useAppStore.getState().terminalLayoutsByTabId[tabId]
  return Boolean(layout && collectLeafIds(layout.root).includes(leafId))
}

/** `refusedAsToday`: true when the caller took the refusal over. */
function sendPaneSplit(
  target: RuntimeClientTarget,
  request: SplitInMainRequest,
  hostTabId: string,
  refusedAsToday: (message: string, drewAhead: boolean) => boolean,
  allowDrawAhead: boolean
): void {
  const { worktreeId, tabId, sourceLeafId, direction, telemetry } = request
  const newLeafId = mintStablePaneId()
  const paneKey = makePaneKey(tabId, newLeafId)
  let mark: TerminalPaneStart | null = null
  let releasePaneTreeHold: (() => void) | null = null
  if (allowDrawAhead && request.drawAhead) {
    mark = markWindowTabStarting(useAppStore, tabId, newLeafId)
    releasePaneTreeHold = holdTabPaneTree(tabId)
    if (!request.drawAhead(newLeafId)) {
      releasePaneTreeHold()
      clearWindowTabMark(useAppStore, paneKey, mark)
      releasePaneTreeHold = null
      mark = null
    }
  }
  const drewAhead = mark !== null
  const forgetFocus =
    !drewAhead && request.keepSourceFocused
      ? expectPaneToMountUnfocused(tabId, newLeafId)
      : () => {}
  const prior = pendingSplitByLeafId.get(sourceLeafId)
  const splitPromise = (async (): Promise<{ sent: false } | { sent: true; frameSeq?: number }> => {
    const [cwd] = await Promise.all([request.cwd, prior])
    // The user closed the drawn-ahead pane before main was asked; cancel before starting a shell.
    if (drewAhead && !isLeafInStore(tabId, newLeafId)) {
      return { sent: false }
    }
    const reply = await callRuntimeRpc<TerminalSplitReply | undefined>(target, 'terminal.split', {
      pane: { worktreeId, tabId: hostTabId, leafId: sourceLeafId },
      newLeafId,
      direction,
      ...(cwd ? { cwd } : {}),
      ...(request.initialSize ? { initialSize: request.initialSize } : {}),
      ...(request.command ? { command: request.command } : {}),
      ...(request.env ? { env: request.env } : {})
    })
    return {
      sent: true,
      frameSeq: typeof reply?.frameSeq === 'number' ? reply.frameSeq : undefined
    }
  })()
  const settled = splitPromise.then(
    () => {},
    () => {}
  )
  pendingSplitByLeafId.set(newLeafId, settled)
  void splitPromise.then(
    (outcome) => {
      if (pendingSplitByLeafId.get(newLeafId) === settled) {
        pendingSplitByLeafId.delete(newLeafId)
      }
      if (!outcome.sent) {
        releasePaneTreeHold?.()
        if (mark) {
          clearWindowTabMark(useAppStore, paneKey, mark)
        }
        return
      }
      if (drewAhead && !isLeafInStore(tabId, newLeafId)) {
        if (mark) {
          clearWindowTabMark(useAppStore, paneKey, mark)
        }
        // Close arrived while `terminal.split` was in flight; close in main before releasing the hold.
        callLayoutApply(
          target,
          worktreeId,
          { type: 'closePane', tabId: hostTabId, leafId: newLeafId },
          () => {
            releasePaneTreeHold?.()
          }
        )
        return
      }
      const releaseHold = releasePaneTreeHold
      const activeMark = mark
      if (releaseHold) {
        afterLayoutFrame(
          outcome.frameSeq,
          () => {
            releaseHold()
            if (activeMark) {
              releaseSplitMarkOnceDrawn(tabId, newLeafId, activeMark)
            }
          },
          layoutFramePositionKey(target)
        )
      } else if (activeMark) {
        releaseSplitMarkOnceDrawn(tabId, newLeafId, activeMark)
      }
      if (telemetry) {
        recordCreatedTerminalPaneSplit(true, { source: telemetry.source, direction })
      }
    },
    (error: unknown) => {
      if (pendingSplitByLeafId.get(newLeafId) === settled) {
        pendingSplitByLeafId.delete(newLeafId)
      }
      forgetFocus()
      releasePaneTreeHold?.()
      const message = error instanceof Error ? error.message : String(error)
      if (refusedAsToday(message, drewAhead)) {
        if (mark) {
          clearWindowTabMark(useAppStore, paneKey, mark)
          if (telemetry) {
            recordCreatedTerminalPaneSplit(true, { source: telemetry.source, direction })
          }
        }
        return
      }
      if (mark) {
        failDrawnAheadSplitMark(tabId, newLeafId, mark, message)
      }
      // A start that failed keeps its pane, which shows why; anything else left no pane.
      console.warn('[layout-owner] split refused:', message)
    }
  )
}

/** A first size for the new pane: its share of the source pane's grid, until it is laid out. */
export function splitPaneFirstSize(
  source: { cols: number; rows: number },
  direction: 'vertical' | 'horizontal'
): { cols: number; rows: number } {
  return direction === 'vertical'
    ? { cols: Math.max(1, Math.floor(source.cols / 2)), rows: source.rows }
    : { cols: source.cols, rows: Math.max(1, Math.floor(source.rows / 2)) }
}
