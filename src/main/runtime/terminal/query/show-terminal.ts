import type {
  RuntimeTerminalMetadata,
  RuntimeTerminalShow
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { TerminalQueriesDeps } from './terminal-queries-contract'
import type { TerminalSummaries } from './terminal-summaries'

/** Read the bound records synchronously. Even building a summary would read the output tail. */
export function terminalMetadata(
  {
    resume,
    records,
    mainSurfaces
  }: Pick<TerminalQueriesDeps, 'resume' | 'records' | 'mainSurfaces'>,
  handle: string
): RuntimeTerminalMetadata {
  // Agent Sleep keeps the handle available. Its stopped process no longer represents the agent.
  if (resume().sleptAgents.find(handle)) {
    return { handle, incarnationId: null, connected: true }
  }
  const live = records.getLivePtyForHandle(handle)
  if (live) {
    const { incarnationId, connected, lastExitCause } = live.pty
    return { handle, incarnationId, connected, ...(lastExitCause && { exitCause: lastExitCause }) }
  }
  // A window pane can outlive its PTY and retain the observed exit cause.
  const { leaf } = records.getLiveLeafForHandle(handle)
  if (leaf.ptyId) {
    records.assertLiveTerminalHandleTargetsPty(handle, leaf.ptyId)
  }
  const pty = leaf.ptyId ? records.ptysById.get(leaf.ptyId) : undefined
  const pane = mainSurfaces.started?.paneOf(leaf.tabId, leaf.leafId)
  return {
    handle,
    incarnationId: pty?.incarnationId ?? null,
    connected: leaf.connected && !pane?.hasStatus,
    ...(leaf.lastExitCause && { exitCause: leaf.lastExitCause })
  }
}

/** One terminal in full. Its handle is checked again after each read that waits. */
export async function showTerminal(
  deps: TerminalQueriesDeps,
  summaries: TerminalSummaries,
  handle: string
): Promise<RuntimeTerminalShow> {
  const { window, records, catalog, screens, input, resume } = deps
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
    paneRuntimeId: leaf.paneRuntimeId,
    ptyId: leaf.ptyId,
    rendererGraphEpoch: window.rendererGraphEpoch,
    ...(agentWait !== undefined ? { agentWait } : {})
  }
}
