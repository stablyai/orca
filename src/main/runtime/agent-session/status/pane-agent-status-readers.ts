import { LazyRuntimeTerminalAgentPresence } from '../../construction/lazy-runtime-terminal-io'
import { resolveStructuredWorkerAuthority } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import { PtyHookRows } from '../../terminal/query/pty-hook-rows'
import { RuntimeTerminalAgentStatusQuery } from '../../terminal/query/runtime-terminal-agent-status-query'
import { AntigravityMailGuard } from '../../terminal/wait/antigravity-mail-guard'
import { RestoredAgentDialogs } from '../../terminal/wait/restored-agent-dialogs'
import { TUI_IDLE_QUIESCENCE_MS } from '../../terminal/wait/terminal-idle-policy'
import type { TuiIdleEvidenceSource } from '../../terminal/wait/tui-idle-evidence-source'
import { TuiIdleHookTurns } from '../../terminal/wait/tui-idle-hook-turns'
import { FreshHookStatuses } from './fresh-hook-statuses'
import type { PaneAgentDetection } from './pane-agent-detection'
import type { PaneAgentIdentities } from './pane-agent-identities'
import { PaneAgentStatuses } from './pane-agent-statuses'
import { adoptedPtyIdleStatus } from './pane-agent-titles'
import type { PaneAgents, PaneAgentsDeps } from './pane-agents-contract'

/** Answers what an agent is doing, by ranking its hook rows, its titles and its screen. */
export function createPaneAgentStatusReaders(
  deps: PaneAgentsDeps,
  identities: PaneAgentIdentities,
  {
    reattachedAgentStatus,
    launchedAgentForegrounds
  }: Pick<PaneAgentDetection, 'reattachedAgentStatus' | 'launchedAgentForegrounds'>,
  isRunningAgent: PaneAgents['isTerminalRunningAgent']
) {
  const { window, host, orchestration, records, ptyHost, screens, input, mail } = deps
  const { inputs } = host
  const getPty = (ptyId: string) => records.ptysById.get(ptyId)
  const getRespawnedAt = (ptyId: string) => input().agentPromptLifecycles.explicitStatusFloor(ptyId)
  const prefersProvider = (ptyId: string) => screens.prefersProviderSnapshot(ptyId)
  const getTitleDisplayClear = (ptyId: string) => records.terminalTitles.displayClear(ptyId)

  const paneAgentStatuses = new PaneAgentStatuses({
    getIdentityReader: () => inputs.getPaneAgentIdentity,
    allRows: () =>
      inputs.getAgentProviderSessionSnapshot?.() ?? inputs.getAgentStatusSnapshot?.() ?? [],
    hookRowsOfPane: (paneKey) => inputs.getAgentProviderSessionRowsForPane?.(paneKey),
    windowStatusOfPane: (paneKey) =>
      window.authoritativeWindowId ? windowStatusReplicaPool(host.key).get(paneKey) : undefined
  })

  const ptyHookRows = new PtyHookRows(
    {
      getPty,
      getHandles: (ptyId) => records.getExistingTerminalHandlesForPtyId(ptyId),
      getPaneKeyForHandle: (handle) => records.getPaneKeyForTerminalHandle(handle),
      getPaneReader: () => inputs.getAgentStatusSnapshotForPane,
      readPublicRows: (paneKey, handle) =>
        inputs.getPublicAgentStatusSnapshotForPane?.(paneKey, handle),
      readAll: () => inputs.getAgentStatusSnapshot?.()
    },
    records.ptyPaneKeys
  )

  const antigravityMailGuard = new AntigravityMailGuard(
    {
      getPty,
      getRecipientAgent: (ptyId) => mail().mailForeground.getRecipientAgent(ptyId),
      getDisplayTitle: (ptyId) => records.terminalTitles.display(ptyId),
      getRespawnedAt,
      prefersProvider,
      isHydrating: (ptyId) => screens.isHydrating(ptyId)
    },
    ptyHookRows,
    screens.trustedScreens
  )

  const restoredAgentDialogs = new RestoredAgentDialogs(
    {
      getPty,
      prefersProvider,
      readWaitScreen: (ptyId) => input().readCurrentTerminalWaitScreen(ptyId),
      shellsReadingChanged: (ptyId) => deps.tabs().touchMobileSessionSnapshotsForPty(ptyId)
    },
    ptyHookRows,
    screens.terminalScreens,
    screens.trustedScreens
  )

  const freshHookStatuses = new FreshHookStatuses(
    {
      restoredDialogMayStand: (ptyId) => restoredAgentDialogs.mayStand(ptyId),
      readBackgroundShells: (ptyId) => restoredAgentDialogs.readBackgroundShells(ptyId),
      getRespawnedAt,
      getMailHandle: (ptyId) => mail().mailboxTerminals.forPty(ptyId)?.handle
    },
    records,
    ptyHookRows
  )

  const terminalAgentPresence = new LazyRuntimeTerminalAgentPresence({
    isLiveStructuredAgent: (handle) =>
      Boolean(resolveStructuredWorkerAuthority(handle, orchestration.openedDb)),
    getLivePty: (handle) => records.getLivePtyForHandle(handle)?.pty ?? null,
    getLiveLeaf: (handle) => records.getLiveLeafForHandle(handle).leaf,
    getPrimaryLeaf: (ptyId) => records.getLeavesForPty(ptyId)[0] ?? null,
    getTrackedPty: (ptyId) => getPty(ptyId) ?? null,
    getTabTitle: (tabId) => records.windowTabs.get(tabId)?.title?.trim() || null,
    getForegroundProcess: (ptyId) => ptyHost.ptyController?.getForegroundProcess(ptyId) ?? null,
    confirmForegroundProcess: (ptyId) =>
      ptyHost.ptyController?.confirmForegroundProcess?.(ptyId) ?? null,
    shellProvenInFront: async (ptyId) =>
      (await launchedAgentForegrounds.readLaunchedAgentForeground(ptyId, null)) === 'shell',
    getTitleDisplayClear
  })

  const terminalAgentStatus = new RuntimeTerminalAgentStatusQuery({
    getController: () => ptyHost.ptyController,
    getLivePty: (handle) => records.getLivePtyForHandle(handle),
    getLiveLeaf: (handle) => records.getLiveLeafForHandle(handle),
    getPrimaryLeaf: (ptyId) => records.getPrimaryLeafForPty(ptyId),
    getTabTitle: (tabId) => records.windowTabs.get(tabId)?.title ?? null,
    getExplicitStatus: (handle, ptyId) => freshHookStatuses.ofHandle(handle, ptyId),
    getLifecycleStatus: (ptyId) => input().agentPromptLifecycles.get(ptyId),
    isRunning: isRunningAgent,
    getTitleDisplayClear,
    flushPendingBlockedStamp: (ptyId) => input().waitBlockedChecks.flushPending(ptyId),
    readScreenClearingBlockedTail: (ptyId, tail) =>
      input().readScreenClearingBlockedTailForPty(ptyId, tail)
  })

  const tuiIdleHookTurns = new TuiIdleHookTurns(
    {
      getPty,
      getHandle: (ptyId) => records.handleByPtyId.get(ptyId),
      getRespawnedAt,
      getLastInputAt: (ptyId) => records.terminalRunFacts.readLastInputAt(ptyId),
      getLifecycle: (ptyId) => input().agentPromptLifecycles.get(ptyId),
      getBlockedSnapshot: (handle, ptyId, agent) =>
        terminalAgentStatus.getBlockedSnapshot(handle, ptyId, agent)
    },
    ptyHookRows
  )

  // Every wait for a resting agent must rank the same evidence the same way.
  const tuiIdleEvidenceSource: TuiIdleEvidenceSource = {
    quiescenceMs: TUI_IDLE_QUIESCENCE_MS,
    getAdoptedPtyIdleStatus: (pty) => adoptedPtyIdleStatus(records, pty),
    getPaneAgent: (ptyId) => identities.paneTuiAgent(ptyId),
    getFirstPartyAgentStatus: (ptyId) =>
      (ptyId ? getPty(ptyId)?.lastExplicitAgentStatus : null) ?? null,
    getHookTurn: (ptyId, agent, options) => tuiIdleHookTurns.read(ptyId, agent, options),
    readScreenLines: (ptyId) => screens.terminalScreens.readLines(ptyId),
    readRuledScreen: (ptyId) => screens.terminalScreens.readRuled(ptyId),
    readCaughtUpRuledScreen: (ptyId) => screens.terminalScreens.readCaughtUpRuled(ptyId),
    readPlaceholderPrefix: (ptyId, fromBottom, line) =>
      screens.terminalScreens.wholeModel(ptyId)?.emulator.readPlaceholderPrefix(fromBottom, line) ??
      null,
    getOutputClockAt: (ptyId) => reattachedAgentStatus.readOutputClockAt(ptyId),
    // Why the pane's own agent: a wait's caller types at once, without mail's probe of a hook-named one.
    isSettledForDelivery: (ptyId) =>
      identities.paneAgent(ptyId) !== null && mail().isAgentSettledForDelivery(ptyId),
    hasEmptyInputComposer: (ptyId) =>
      screens.readCaughtUpComposerTypedText(ptyId) === '' &&
      !input().terminalInputHolds.isAwaitingUserInput(ptyId),
    readCursorLineContext: (ptyId, rows) => screens.readCaughtUpCursor(ptyId, rows),
    hasUnexpectedLaunchComposerText: (ptyId, readScreen) =>
      input().hasUnexpectedLaunchComposerText(ptyId, readScreen),
    readScreenClearingBlockedTail: (ptyId, tail) =>
      input().readScreenClearingBlockedTailForPty(ptyId, tail)
  }

  return {
    paneAgentStatuses,
    ptyHookRows,
    antigravityMailGuard,
    restoredAgentDialogs,
    freshHookStatuses,
    terminalAgentPresence,
    terminalAgentStatus,
    tuiIdleEvidenceSource
  }
}
