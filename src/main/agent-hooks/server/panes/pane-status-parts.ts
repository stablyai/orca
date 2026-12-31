import { AgentEndings } from '../exits/agent-endings'
import { AgentPresenceChecks } from '../exits/agent-presence-checks'
import { CommandMarkProofs } from '../exits/command-mark-proofs'
import { EndedAgentReconciliation } from '../exits/ended-agent-reconciliation'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import { HookOwnerChecks } from '../ingest/hook-owner-checks'
import { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { StatusRowParts } from '../rows/status-row-parts'
import { StatusRowRemoval } from '../rows/status-row-removal'
import { TerminalAgentDirectory } from '../rows/terminal-agent-directory'
import { PaneAgents } from './pane-agents'
import { PaneMemory } from './pane-memory'
import { PaneRetirementFences } from './pane-retirement-fences'
import { PaneSleep } from './pane-sleep'
import { PaneStatusGate } from './pane-status-gate'
import { PaneStatusMove } from './pane-status-move'
import { PaneStatusTeardown } from './pane-status-teardown'
import { TabStatusTeardown } from './tab-status-teardown'
import { WorktreeStatusTeardown } from './worktree-status-teardown'

export type PaneStatusParts = ReturnType<typeof createPaneStatusParts>

/** Builds what decides which agent a pane holds, and how its status moves, sleeps and ends. */
export function createPaneStatusParts(
  rowParts: StatusRowParts,
  /** The ingest, built after the panes it writes. */
  apply: AgentStatusApplier['apply']
) {
  const {
    run,
    aliases,
    canonicalStatus,
    subscribers,
    terminals,
    observedPanes,
    promptSent,
    cliWriters,
    localHooks,
    rows,
    launchAuthority,
    exits,
    persistence,
    observations,
    rowTiming,
    programStatus,
    waitReasons,
    publisher,
    continuations,
    modelWaits,
    pendingReads,
    commits,
    facets,
    agentIdentities
  } = rowParts
  const paneFences = new PaneRetirementFences(rows.state.lastStatusByPaneKey, aliases)
  const paneGate = new PaneStatusGate(rows.state, aliases, paneFences)
  const tmuxStatus = new TmuxPaneStatus({
    canonical: canonicalStatus,
    agentIdentities,
    localHooks,
    authority: launchAuthority,
    env: () => run.env,
    isRetired: (paneKey, event) => paneGate.decide(paneKey, event) === 'suppress',
    clearPane: (paneKey, options) => teardown.clear(paneKey, options),
    commitRow: (before, after) => commits.commit(before, after),
    publish: (row) => publisher.publish(row),
    paneCleared: (clear) => subscribers.emitPaneCleared(clear)
  })
  const agents = new PaneAgents({ rows, aliases, tmuxStatus, facets, exits, terminals, run })
  const memory = new PaneMemory({
    rowTiming,
    observedPanes,
    launchAuthority,
    promptSent,
    paneGate,
    programStatus,
    waitReasons
  })
  const removal = new StatusRowRemoval({
    rows,
    aliases,
    tmuxStatus,
    rowTiming,
    heldStops: programStatus.heldStops,
    waitReasons,
    launchAuthority,
    observedPanes,
    promptSent,
    pendingReads,
    commits,
    persistence,
    subscribers
  })
  const teardown = new PaneStatusTeardown({
    rows,
    aliases,
    paneFences,
    paneGate,
    launchAuthority,
    observations,
    memory,
    rowTiming,
    observedPanes,
    promptSent,
    exits,
    modelWaits,
    tmuxStatus,
    pendingReads,
    commits,
    persistence,
    subscribers,
    waitReasons,
    forgetProofs: (paneKey, paneRetired) => commandMarks.forget(paneKey, paneRetired)
  })
  const endings = new AgentEndings({
    rows,
    aliases,
    agents,
    exits,
    terminals,
    commits,
    persistence,
    subscribers,
    waitReasons
  })
  const reconciliation = new EndedAgentReconciliation({
    rows,
    aliases,
    agents,
    endings,
    exits,
    teardown,
    tmuxStatus,
    terminals,
    heldStops: programStatus.heldStops,
    commits,
    persistence
  })
  const commandMarks: CommandMarkProofs = new CommandMarkProofs({
    rows,
    aliases,
    agents,
    terminals,
    teardown,
    reconciliation,
    tmuxStatus,
    persistence,
    checkPresence: (paneKey) => presence.check(paneKey)
  })
  const presence = new AgentPresenceChecks({
    rows,
    aliases,
    run,
    continuations,
    reconciliation,
    commandMarks,
    exits,
    ownerUndecided: (paneKey) => ownerChecks.isUndecided(paneKey),
    apply
  })
  const ownerChecks = new HookOwnerChecks(rows.state, {
    env: () => run.env,
    statusHooksEnabled: () => run.statusHooksEnabled,
    resolvePaneKey: (paneKey) => aliases.resolve(paneKey),
    checkAgentPresence: (paneKey) => presence.check(paneKey),
    apply
  })
  const paneMove = new PaneStatusMove({
    rows,
    aliases,
    launchAuthority,
    paneGate,
    paneFences,
    cliWriters,
    exits,
    memory,
    pendingReads,
    modelWaits,
    commits,
    persistence
  })
  const paneSleep = new PaneSleep({
    rows,
    aliases,
    agents,
    tmuxStatus,
    terminals,
    exits,
    rowTiming,
    programStatus,
    waitReasons,
    removal,
    commits,
    persistence,
    publisher,
    subscribers
  })
  const tabTeardown = new TabStatusTeardown({
    rows,
    aliases,
    paneFences,
    launchAuthority,
    memory,
    observedPanes,
    promptSent,
    exits,
    commandMarks,
    modelWaits,
    tmuxStatus,
    pendingReads,
    commits,
    persistence,
    subscribers
  })
  const worktreeTeardown = new WorktreeStatusTeardown({
    rows,
    launchAuthority,
    paneGate,
    observations,
    removal,
    teardown,
    commits,
    persistence,
    subscribers
  })
  const agentDirectory = new TerminalAgentDirectory({
    agents: agentIdentities,
    rows,
    canonicalStatus,
    tmuxStatus,
    aliases,
    observedPanes
  })

  return {
    paneFences,
    paneGate,
    tmuxStatus,
    agents,
    memory,
    removal,
    teardown,
    endings,
    reconciliation,
    commandMarks,
    presence,
    ownerChecks,
    paneMove,
    paneSleep,
    tabTeardown,
    worktreeTeardown,
    agentDirectory
  }
}
