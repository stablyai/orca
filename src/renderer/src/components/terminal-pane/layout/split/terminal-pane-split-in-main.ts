// Main writes and starts splits under the window's pane id; the window draws the pane from main's frame and attaches to its terminal.
import type { TerminalPaneSplitSource } from '#shared/feature-education/feature-education-telemetry'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { mintStablePaneId } from '@/lib/pane-manager/pane-layout/mint-stable-pane-id'
import { notifyEqualizedTerminalSplit } from './TerminalSplitNotice'
import { layoutContainsLeafId } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { refusalActsAsToday } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '#shared/errors/error-message'
import { notePaneStartedOnServer } from '@/runtime/hosted-terminals/creation/pane-started-on-server'
import { expectPaneToMountFocused } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { useAppStore } from '@/store/index'
import { recordCreatedTerminalPaneSplit } from './terminal-pane-split-completion'

export type SplitInMainRequest = {
  worktreeId: string
  tabId: string
  sourceLeafId: string
  direction: 'vertical' | 'horizontal'
  equalize?: boolean
  /** A promise is awaited before asking main; a known cwd or `inheritCwd` asks at once. */
  cwd?: string | Promise<string>
  /** Without `cwd`, local main reads the source pane's live cwd after it draws the pane; `fallback` when it can't. */
  inheritCwd?: { fallback?: string }
  initialSize?: { cols: number; rows: number }
  command?: string
  env?: Record<string, string>
  /** The user's split; startup splits record no interaction. */
  telemetry?: { source: TerminalPaneSplitSource }
  /** Focus stays on the source pane when the new pane mounts, as a startup split's does. */
  keepSourceFocused?: true
}

/** Ask main; paired/twin refusals delegate to the caller’s window split path. */
export function splitPaneInMain(request: SplitInMainRequest, asToday: () => void): boolean {
  if (runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), request.worktreeId)) {
    return false
  }
  sendPaneSplit({ kind: 'local' }, request, request.tabId, (message) => {
    if (
      message === 'host_not_owned' &&
      refusalActsAsToday(useAppStore.getState(), request.worktreeId, 'host_not_owned')
    ) {
      asToday()
      return true
    }
    return false
  })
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
  // A paired server may predate `inheritCwd`: it gets the cwd the window resolved.
  const { inheritCwd: _inheritCwd, ...rest } = request
  sendPaneSplit(
    { kind: 'environment', environmentId: route.environmentId },
    rest,
    serverTabId,
    () => false
  )
  return true
}

/** Main writes the pane and its frame draws it; the window draws nothing first. `refusedAsToday`: true when the caller took the refusal over. */
function sendPaneSplit(
  target: RuntimeClientTarget,
  request: SplitInMainRequest,
  hostTabId: string,
  refusedAsToday: (message: string) => boolean
): void {
  const { worktreeId, tabId, sourceLeafId, direction, telemetry } = request
  const newLeafId = mintStablePaneId()
  notePaneStartedOnServer(newLeafId)
  const forgetFocus = request.keepSourceFocused
    ? () => {}
    : expectPaneToMountFocused(tabId, newLeafId)
  const ask = (cwd: string | undefined): Promise<unknown> =>
    callRuntimeRpc(target, 'terminal.split', {
      pane: { worktreeId, tabId: hostTabId, leafId: sourceLeafId },
      newLeafId,
      direction,
      equalize: request.equalize,
      ...(cwd ? { cwd } : request.inheritCwd ? { inheritCwd: request.inheritCwd } : {}),
      ...(request.initialSize ? { initialSize: request.initialSize } : {}),
      ...(request.command ? { command: request.command } : {}),
      ...(request.env ? { env: request.env } : {})
    })
  const { cwd } = request
  const reply = typeof cwd === 'string' || cwd === undefined ? ask(cwd) : cwd.then(ask)
  void reply.then(
    () => {
      if (telemetry) {
        recordCreatedTerminalPaneSplit(true, {
          source: telemetry.source,
          direction,
          equalize: request.equalize
        })
      }
    },
    (error: unknown) => {
      forgetFocus()
      const message = errorMessage(error)
      if (refusedAsToday(message)) {
        return
      }
      // A start that failed keeps its pane, which shows why; anything else left no pane.
      if (
        telemetry &&
        request.equalize &&
        layoutContainsLeafId(
          useAppStore.getState().terminalLayoutsByTabId[tabId]?.root ?? null,
          newLeafId
        )
      ) {
        notifyEqualizedTerminalSplit()
      }
      console.warn('[layout-owner] split refused:', message)
    }
  )
}

/** A first size for the new pane: its share of the source pane's grid, until it is laid out. A column less
 *  than half, which the divider and padding take: zsh leaves a stray "%" when it starts wider than it is drawn. */
export function splitPaneFirstSize(
  source: { cols: number; rows: number },
  direction: 'vertical' | 'horizontal'
): { cols: number; rows: number } {
  return direction === 'vertical'
    ? { cols: Math.max(1, Math.floor(source.cols / 2) - 1), rows: source.rows }
    : { cols: source.cols, rows: Math.max(1, Math.floor(source.rows / 2)) }
}
