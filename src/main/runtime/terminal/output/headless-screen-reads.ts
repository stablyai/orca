import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { RendererTerminalSerializer } from '../view/renderer-terminal-serializer'
import type { HeadlessScreenModels, HeadlessScreenState } from './headless-screen-models'
import type { HeadlessScreensDeps } from './headless-screens-contract'
import { HeadlessTerminalSnapshots } from './headless-terminal-snapshots'
import { PaintedTerminalReads } from './painted-terminal-reads'
import { TerminalBufferSelection } from './terminal-buffer-selection'
import { TrustedTerminalScreens } from './trusted-terminal-screens'

/** What reads a screen back for clients, prompts and mail, from whichever copy of it is whole. */
export function createHeadlessScreenReads(
  { window, records, ptyHost, output, agents, recovery, tabs }: HeadlessScreensDeps,
  state: HeadlessScreenState,
  { headlessRetention, providerBuffers, terminalScreens }: HeadlessScreenModels
) {
  const getModel = (ptyId: string) => state.live.get(ptyId)
  const { prefersProvider } = state
  const getController = () => ptyHost.ptyController
  const getOutputSequence = (ptyId: string) => output.getPtyOutputSequence(ptyId)
  const getLifecycleGeneration = (ptyId: string) => records.ptyGenerations.of(ptyId)

  const headlessSnapshots = new HeadlessTerminalSnapshots(
    state.live,
    headlessRetention,
    records.terminalTitles,
    records.terminalCwds
  )

  const bufferSelection = new TerminalBufferSelection(
    {
      getController,
      prefersProvider,
      providerOwnsScrollback: (ptyId) =>
        getModel(ptyId)?.providerOwnsScrollback === true ||
        getController()?.canProvideAuthoritativeBufferSnapshot?.(ptyId) === true,
      serializeHeadless: (ptyId, opts) => headlessSnapshots.serialize(ptyId, opts),
      getCwd: (ptyId) => records.terminalCwds.cwdOf(ptyId),
      preferTrackedLastTitle: (ptyId, snapshot) =>
        records.terminalTitles.preferForSnapshot(ptyId, snapshot)
    },
    providerBuffers
  )

  const getUnsentLaunchDraft = (ptyId: string): string | undefined => {
    const pty = records.ptysById.get(ptyId)
    const pane = parsePaneKey(records.paneOfPty(pty).paneKey ?? '')
    if (!pty || !pane) {
      return undefined
    }
    const rows = tabs().mobileSessionTabsByWorktree.get(records.tabWorkspaceOf(pty))?.tabs
    const row = rows?.find(
      (tab) =>
        tab.type === 'terminal' && tab.parentTabId === pane.tabId && tab.leafId === pane.leafId
    )
    return row?.type === 'terminal' ? row.launchDraft : undefined
  }

  const paintedReads = new PaintedTerminalReads(
    {
      getModel,
      getController,
      getLifecycleGeneration,
      isCurrentGeneration: (ptyId, generation) =>
        records.ptyGenerations.isCurrent(ptyId, generation),
      getOutputSequence,
      getSize: (ptyId) => ptyHost.getTerminalSize(ptyId),
      isRecoveredWorker: (ptyId) => recovery().legacyWorkerRecovery.hasRecoveredPty(ptyId),
      isUnattachedLocalDaemon: (ptyId) => ptyHost.isKnownUnattachedLocalDaemonPty(ptyId),
      getUnsentLaunchDraft
    },
    terminalScreens,
    providerBuffers
  )

  const trustedScreens = new TrustedTerminalScreens(
    {
      getModel,
      prefersProvider,
      isHydrating: (ptyId) => state.hydration.get(ptyId) === 'pending',
      getOutputSequence,
      getLifecycleGeneration,
      isMailGuardTarget: (ptyId) => agents().antigravityMailGuard.isTarget(ptyId)
    },
    terminalScreens
  )

  const rendererTerminalSerializer = new RendererTerminalSerializer({
    getHandleRecord: (handle) => records.handles.get(handle),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getAvailableAuthoritativeWindowId: () => window.graphAuthority.liveWindowId(),
    getPtyController: getController
  })

  return {
    headlessSnapshots,
    bufferSelection,
    paintedReads,
    trustedScreens,
    rendererTerminalSerializer
  }
}
