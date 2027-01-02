import { SleptLeafHandles } from '../../session-graph/slept-leaf-handles'
import { TerminalSurfaceIdentity } from '../../workspaces/persisted-surfaces/terminal-surface-identity'
import { ProviderTerminalHandles } from '../identity/provider-terminal-handles'
import { PtyPaneKeys } from '../identity/pty-pane-keys'
import { TerminalHandleLeaves } from '../identity/terminal-handle-leaves'
import { TerminalHandleRetirement } from '../identity/terminal-handle-retirement'
import { TerminalHandles } from '../identity/terminal-handles'
import { createCrewNotifiedTerminalIdentity } from '../identity/terminal-identity-crew-notice'
import { TerminalResumeScopes } from '../input/terminal-resume-scopes'
import { PtyExitFacts } from '../lifecycle/pty-exit-facts'
import { TerminalCwdTracker } from '../output/terminal-cwd-tracker'
import { TerminalLineCursors } from '../output/terminal-line-cursors'
import { TrackedTerminalTitles } from '../output/tracked-terminal-titles'
import { TerminalIntentionalStops } from '../stop/terminal-intentional-stops'
import { TerminalPaneWaits } from '../view/terminal-pane-waits'
import { RuntimeTerminalWaiterRegistry } from '../wait/terminal-waiter-registry'
import { NamedTerminals } from './named-terminals'
import { leafPaneKey } from './leaf-pane-key'
import { PaneTerminals } from './pane-terminals'
import { runtimeLeafKey } from './runtime-leaf-record-projection'
import type { RuntimeLeafRecord } from './runtime-terminal-state-records'
import { TerminalAddresses } from './terminal-addresses'
import { TerminalIdentityReads } from './terminal-identity-reads'
import type { TerminalRecordsDeps } from './terminal-records-contract'

/** The records behind `TerminalRecordsPart`, the handles that name them, and what is looked up between the two. */
export function createTerminalRecordControls(
  deps: TerminalRecordsDeps,
  leavesOf: (ptyId: string) => readonly RuntimeLeafRecord[]
) {
  const { window, host, orchestration } = deps
  const terminalWaiters = new RuntimeTerminalWaiterRegistry()
  const terminalIdentity = createCrewNotifiedTerminalIdentity(orchestration.crewChanges)
  const getPty = (ptyId: string) => terminalIdentity.ptys.get(ptyId)
  const getLeaf = (tabId: string, leafId: string) =>
    terminalIdentity.leaves.get(runtimeLeafKey(tabId, leafId))
  const getWslDistro = (ptyId: string) => deps.ptyHost().wslDistroOf(ptyId)

  const terminalLineCursors = new TerminalLineCursors(terminalIdentity)
  const terminalHandleRetirement = new TerminalHandleRetirement(terminalIdentity, terminalWaiters)

  const terminalHandles = new TerminalHandles(
    terminalIdentity,
    {
      runtimeId: host.runtimeId,
      getLeavesForPty: leavesOf,
      paneOf: (pty) => panes.of(pty),
      sleptHandleOf: (leaf) => sleptLeafHandles.handleOf(leaf),
      deliverPendingMail: (ptyId) => deps.mail().deliverPendingMessagesForPty(ptyId)
    },
    terminalLineCursors,
    terminalHandleRetirement
  )
  const providerTerminalHandles = new ProviderTerminalHandles(
    terminalIdentity,
    {
      getLeavesForPty: leavesOf,
      releaseStoppedName: (ptyId, handle) =>
        deps.resume().sleptAgents.releaseStoppedName(ptyId, handle)
    },
    terminalHandles,
    terminalHandleRetirement
  )
  const sleptLeafHandles = new SleptLeafHandles({
    identity: terminalIdentity,
    runtimeId: host.runtimeId,
    statusRowsOf: (paneKey) => host.inputs.getAgentStatusSnapshotForPane?.(paneKey) ?? [],
    sleepRecordOf: (paneKey) => deps.resume().sleepingMailRecord(paneKey),
    savedPaneOf: (paneKey) => deps.resume().sleptAgents.savedPaneOf(paneKey),
    latestDispatchOf: (paneKey) =>
      orchestration.openedDb?.dispatchLookup.getLatestDispatchForTerminal('', paneKey),
    adoptFirstPty: (leafKey, ptyId, generation) =>
      terminalHandles.adoptFirstPtyForLeaf(leafKey, ptyId, generation),
    lineCursors: terminalLineCursors
  })

  const panes = new PaneTerminals(deps, terminalIdentity, terminalHandles, sleptLeafHandles)
  const named = new NamedTerminals(
    deps,
    terminalIdentity,
    terminalHandles,
    sleptLeafHandles,
    panes,
    leavesOf
  )
  const terminalHandleLeaves = new TerminalHandleLeaves({
    getRecord: (handle) => terminalIdentity.handles.get(handle),
    getLeaf,
    repairHandle: (handle, context) => void named.livePty(handle, context),
    isSleptLeafBinding: (handle, leaf) => sleptLeafHandles.isSleptBinding(handle, leaf)
  })
  const addresses = new TerminalAddresses(
    deps,
    terminalIdentity,
    terminalHandles,
    terminalHandleLeaves,
    named,
    panes
  )
  const identityReads = new TerminalIdentityReads(deps, terminalIdentity, panes)

  const intentionalPtyStops = new TerminalIntentionalStops((...stop) =>
    deps.workers().onPtyStopSettled(...stop)
  )
  const ptyExitFacts = new PtyExitFacts(
    {
      getStore: () => host.store,
      resolveTerminalPane: (paneKey) => deps.queries().resolveTerminalPane(paneKey),
      paneOf: (pty) => panes.of(pty),
      tryGetSessionHostId: (worktreeId) => deps.sessions().findSessionHostId(worktreeId)
    },
    intentionalPtyStops
  )
  const ptyPaneKeys = new PtyPaneKeys({
    getPaneKey: (ptyId) => panes.of(getPty(ptyId)).paneKey,
    getRestoredAuthority: (ptyId) => orchestration.restoredAuthorityOf(ptyId),
    getLeaves: leavesOf,
    getHandles: (ptyId) => terminalHandles.existingForPty(ptyId),
    getSessionRows: (handle) => host.inputs.getAgentProviderSessionRowsForPane?.('', handle) ?? [],
    makeLeafPaneKey: leafPaneKey
  })
  const terminalSurfaceIdentity = new TerminalSurfaceIdentity({
    getWorkspaceSession: (id) => deps.sessions().getWorkspaceSessionForWorktree(id),
    getOwnWorkspaceSession: (id) => deps.sessions().getOwnWorkspaceSessionForWorktree(id),
    isGraphReady: () => window.graphStatus === 'ready',
    getPty,
    paneOf: (pty) => panes.of(pty),
    getHandle: (ptyId) => terminalIdentity.reverse.get(ptyId),
    getTab: (tabId) => terminalIdentity.tabs.get(tabId),
    getLeaf,
    getLeavesForPty: leavesOf
  })
  const paneWaits = new TerminalPaneWaits(window.graphSyncCallbacks, {
    getLeaves: () => terminalIdentity.leaves.values(),
    getLeaf,
    issueHandle: (leaf) => terminalHandles.issueLeaf(leaf),
    resolveLeafForHandle: (handle) => terminalHandleLeaves.resolve(handle),
    getHandleRecord: (handle) => terminalIdentity.handles.get(handle)
  })
  const terminalTitles = new TrackedTerminalTitles({
    getPty,
    getLeaves: leavesOf,
    getTracker: (ptyId) => deps.output().titleTrackers.get(ptyId)?.tracker
  })
  // OSC 7 carries live host cwd for relative mobile file taps.
  const terminalCwds = new TerminalCwdTracker({ getPty, getWslDistro })
  const terminalResumeScopes = new TerminalResumeScopes({
    getPty,
    getWslDistro,
    getPtyId: (handle) => deps.input().handlePtyId(handle),
    ensureStructuredSessionHost: () => deps.chatHost().ensureStructuredAgentSessionHost()
  })

  return {
    terminalWaiters,
    terminalIdentity,
    terminalLineCursors,
    terminalHandleRetirement,
    terminalHandles,
    providerTerminalHandles,
    sleptLeafHandles,
    terminalHandleLeaves,
    panes,
    named,
    addresses,
    identityReads,
    intentionalPtyStops,
    ptyExitFacts,
    ptyPaneKeys,
    terminalSurfaceIdentity,
    paneWaits,
    terminalTitles,
    terminalCwds,
    terminalResumeScopes
  }
}
