import type { TerminalPaneSplitSource } from '../../../../../../shared/feature-education/feature-education-telemetry'
import { shouldEqualizeTerminalSplits } from '@/lib/terminal/layout/terminal-split-preference'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { splitWebRuntimeTerminal } from '@/runtime/hosted-terminals/actions/web-runtime-terminal-split'
import {
  isHostTabPane,
  notifyHostTabSplitRefused,
  readHostPublishedSplitSourcePtyId
} from '@/runtime/hosted-terminals/actions/web-runtime-split-source-pty'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { resolveSplitCwd, type PaneCwdMap } from './resolve-split-cwd'
import { recordCreatedTerminalPaneSplit } from './terminal-pane-split-completion'
import { notifyEqualizedTerminalSplit } from './TerminalSplitNotice'
import {
  splitPaneFirstSize,
  splitPaneInMain,
  splitServerPane,
  type SplitInMainRequest
} from './terminal-pane-split-in-main'

type SplitArgs = {
  worktreeId: string
  tabId: string
  manager: PaneManager
  getManager?: () => PaneManager | null
  paneTransports: Map<number, PtyTransport>
  paneCwdMap: PaneCwdMap
  fallbackCwd: string
  pane: ManagedPane
  direction: 'vertical' | 'horizontal'
  source: TerminalPaneSplitSource
}

export function splitTerminalPaneWithInheritedCwd(args: SplitArgs): void {
  const sourcePane = { worktreeId: args.worktreeId, tabId: args.tabId, leafId: args.pane.leafId }
  // Why the host's binding: a pane whose attach is still in flight has no transport id yet.
  const ptyId =
    args.paneTransports.get(args.pane.id)?.getPtyId() ??
    readHostPublishedSplitSourcePtyId(sourcePane)
  if (
    splitWebRuntimeTerminal(
      ptyId,
      args.direction,
      args.source,
      notifyEqualizedTerminalSplit,
      sourcePane
    )
  ) {
    return
  }
  // Main starts the split and frames draw it; handle-less server-framed panes use their paired main.

  const request: SplitInMainRequest = {
    worktreeId: args.worktreeId,
    tabId: args.tabId,
    sourceLeafId: args.pane.leafId,
    direction: args.direction,
    equalize: shouldEqualizeTerminalSplits(),
    initialSize: splitPaneFirstSize(args.pane.terminal, args.direction),
    telemetry: { source: args.source }
  }
  const asToday = (): void => splitLocally(args, () => splitCwd(args, ptyId))
  // Local main reads the source's live cwd itself, so the split is not held behind a window lookup.
  if (splitPaneInMain({ ...request, ...knownOrInheritedCwd(args) }, asToday)) {
    return
  }
  const cwd = splitCwd(args, ptyId)
  if (splitServerPane({ ...request, cwd: 'cwd' in cwd ? cwd.cwd : cwd.cwdPromise })) {
    return
  }

  if (isHostTabPane(sourcePane)) {
    notifyHostTabSplitRefused(sourcePane)
    return
  }
  splitLocally(args, () => splitCwd(args, ptyId))
}

/** The new pane's cwd: the source pane's when known, else resolved from its terminal. */
type SplitCwd = { cwd: string } | { cwdPromise: Promise<string> }

function splitCwd(args: SplitArgs, ptyId: string | null): SplitCwd {
  const cached = args.paneCwdMap.get(args.pane.id)
  if (cached?.confirmed && cached.cwd) {
    return { cwd: cached.cwd }
  }
  return {
    cwdPromise:
      cached?.pendingCwd ??
      resolveSplitCwd({
        paneCwdMap: args.paneCwdMap,
        sourcePaneId: args.pane.id,
        sourcePtyId: ptyId,
        fallbackCwd: args.fallbackCwd
      })
  }
}

/** The confirmed cwd when known; otherwise main's own read of the source pane, then the window's best guess. */
function knownOrInheritedCwd(args: SplitArgs): Pick<SplitInMainRequest, 'cwd' | 'inheritCwd'> {
  const cached = args.paneCwdMap.get(args.pane.id)
  if (cached?.confirmed && cached.cwd) {
    return { cwd: cached.cwd }
  }
  return { inheritCwd: { fallback: cached?.cwd || args.fallbackCwd } }
}

/** `cwd` is read only once a manager is there to split. */
function splitLocally(args: SplitArgs, cwd: () => SplitCwd): void {
  const manager = args.getManager ? args.getManager() : args.manager
  if (!manager) {
    return
  }
  const equalize = shouldEqualizeTerminalSplits()
  const createdPane = manager.splitPane(args.pane.id, args.direction, { ...cwd(), equalize })
  recordCreatedTerminalPaneSplit(createdPane, {
    equalize,
    source: args.source,
    direction: args.direction
  })
}
