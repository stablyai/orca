import type { RuntimeTerminalShow } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isTerminalTabPinnedInSession } from '../../session-tabs/terminal-retirement/paired-host-terminal-close'
import type { TerminalQueriesDeps } from './terminal-queries-contract'
import type { TerminalSummaries } from './terminal-summaries'

/** One terminal in full. Its handle is checked again after each read that waits. */
export async function showTerminal(
  deps: TerminalQueriesDeps,
  summaries: TerminalSummaries,
  handle: string
): Promise<RuntimeTerminalShow> {
  const { window, records, catalog, screens, input, resume, host, sessions } = deps
  const isTabPinned = (worktreeId: string, tabId: string) =>
    sessions
      .sessionHostIdsOfTab(worktreeId, tabId)
      .some((hostId) =>
        isTerminalTabPinnedInSession(host.store?.getWorkspaceSession(hostId), { worktreeId, tabId })
      )
  // A slept agent shows as the idle agent in its pane, not as its stopped process.
  const live = resume().sleptAgents.find(handle) ? null : records.getLivePtyForHandle(handle)
  if (live) {
    const { pty, record } = live
    const summary = summaries.ofPty(pty, await catalog.getResolvedWorktreeMap())
    const preview = await screens.paintedReads.preview(pty.ptyId, summary.preview)
    records.assertLiveTerminalHandleTargetsPty(handle, pty.ptyId)
    const agentWait = await input.getTerminalInteractiveWait(handle)
    const recorded = records.paneOfPty(pty)
    return {
      ...summary,
      preview,
      tabId: recorded.tabId ?? record.tabId,
      pinned: isTabPinned(summary.worktreeId, recorded.tabId ?? record.tabId),
      leafId: parsePaneKey(recorded.paneKey ?? '')?.leafId ?? record.leafId,
      paneRuntimeId: -1,
      ptyId: pty.ptyId,
      rendererGraphEpoch: window.rendererGraphEpoch,
      ...(agentWait !== undefined ? { agentWait } : {})
    }
  }
  const graphEpoch = window.graphAuthority.captureReadyEpoch()
  const worktreesById = await catalog.getResolvedWorktreeMap()
  window.graphAuthority.assertStableReady(graphEpoch)
  const leaf =
    resume().sleptAgents.unmountedLeaf(handle) ?? records.getLiveLeafForHandle(handle).leaf
  const summary = summaries.ofLeaf(leaf, worktreesById)
  const preview = leaf.ptyId
    ? await screens.paintedReads.preview(leaf.ptyId, summary.preview)
    : summary.preview
  window.graphAuthority.assertStableReady(graphEpoch)
  if (leaf.ptyId) {
    records.assertLiveTerminalHandleTargetsPty(handle, leaf.ptyId)
  }
  const agentWait = await input.getTerminalInteractiveWait(handle)
  return {
    ...summary,
    preview,
    pinned: isTabPinned(summary.worktreeId, summary.tabId),
    paneRuntimeId: leaf.paneRuntimeId,
    ptyId: leaf.ptyId,
    rendererGraphEpoch: window.rendererGraphEpoch,
    ...(agentWait !== undefined ? { agentWait } : {})
  }
}
