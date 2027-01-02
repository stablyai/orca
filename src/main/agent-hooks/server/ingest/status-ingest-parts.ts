import { AgentHookAttributionDiagnostics } from '#shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import type { PaneStatusParts } from '../panes/pane-status-parts'
import { RetainedLaunches } from '../panes/retained-launches'
import { OpenDialogRenewals } from '../rows/open-dialog-renewals'
import type { StatusRowParts } from '../rows/status-row-parts'
import { TerminalEvidenceRefresh } from '../rows/terminal-evidence-refresh'
import { RelaySessionGenerations } from '../transport/relay-session-generations'
import { AgentStatusApplier } from './agent-status-applier'
import { ClaudeStatusLineIngest } from './claude-statusline-ingest'
import { HookTranscriptPrefetch } from './hook-transcript-prefetch'
import { LaunchIdentityIngest } from './launch-identity-ingest'
import { LocalHookFollowUp } from './local-hook-follow-up'
import { LocalHookIngest } from './local-hook-ingest'
import { LocalHookNormalizer } from './local-hook-normalizer'
import { OpenCodeSessionBindingLoop } from './opencode-session-binding-loop'
import { ProgramPaneClaims } from './program-pane-claims'
import { RelayedHookIngest } from './relayed-hook-ingest'
import { SpoolHookReplay } from './spool-hook-replay'
import { StructuredChildWork } from './structured-child-work'
import { StructuredStatusIngest } from './structured-status-ingest'
import { TerminalStatusIngest } from './terminal-status-ingest'

export type StatusIngestParts = ReturnType<typeof createStatusIngestParts>

/** Builds every way status arrives: hooks from this host, its spool and its relays, terminals, launches
 *  and native chats. */
export function createStatusIngestParts(rowParts: StatusRowParts, paneParts: PaneStatusParts) {
  const {
    run,
    aliases,
    canonicalStatus,
    subscribers,
    terminals,
    watermarks,
    observedPanes,
    terminalHandles,
    promptSent,
    cliWriters,
    rowFiling,
    localHooks,
    rows,
    launchAuthority,
    exits,
    persistence,
    observations,
    rowTiming,
    programStatus,
    publisher,
    helperKills,
    childWorkExpiry,
    modelWaits,
    transcriptPolls,
    stopReplyReads,
    interrupts,
    assistantMessageRetries,
    pendingReads,
    commits,
    writer,
    facets
  } = rowParts
  const {
    paneFences,
    paneGate,
    agents,
    removal,
    teardown,
    endings,
    reconciliation,
    presence,
    ownerChecks,
    paneMove
  } = paneParts
  const attributionDiagnostics = new AgentHookAttributionDiagnostics()
  const relaySessions = new RelaySessionGenerations()
  const retainedLaunches = new RetainedLaunches(paneGate, launchAuthority)
  const openCodeSessionBinding = new OpenCodeSessionBindingLoop({
    hookState: () => rows.state,
    localHookFilter: () => localHooks.filter
  })

  const applier = new AgentStatusApplier({
    rows,
    commits,
    writer,
    rowTiming,
    watermarks,
    promptSent,
    cliWriters,
    facets,
    heldStops: programStatus.heldStops,
    agents,
    terminals,
    exits,
    endings,
    reconciliation,
    pendingReads,
    helperKills,
    interrupts
  })
  const normalizer = new LocalHookNormalizer({
    rows,
    run,
    paneGate,
    observations,
    rowFiling,
    childWorkExpiry,
    modelWaits,
    openCodeSessionBinding
  })
  const followUp = new LocalHookFollowUp({
    rows,
    applier,
    helperKills,
    assistantMessageRetries,
    stopReplyReads
  })
  const localHookIngest = new LocalHookIngest({
    localHooks,
    normalizer,
    paneGate,
    ownerChecks,
    observations,
    launchAuthority,
    followUp,
    presence,
    transcriptPolls
  })
  const transcriptPrefetch = new HookTranscriptPrefetch()
  const spool = new SpoolHookReplay({
    rows,
    run,
    aliases,
    localHooks,
    normalizer,
    ownerChecks,
    transcriptPrefetch,
    exits,
    paneGate,
    launchAuthority,
    followUp,
    transcriptPolls,
    observedPanes
  })
  const launchIdentity = new LaunchIdentityIngest({
    rows,
    aliases,
    rowFiling,
    agents,
    exits,
    rowTiming,
    commits,
    persistence,
    publisher,
    applier
  })
  const refresh = new TerminalEvidenceRefresh({
    rows,
    watermarks,
    cliWriters,
    rowTiming,
    observedPanes,
    commits,
    persistence,
    publisher,
    subscribers
  })
  const openDialogs = new OpenDialogRenewals({ rows, presence, refresh })
  const terminalStatus = new TerminalStatusIngest({
    rows,
    aliases,
    rowFiling,
    paneGate,
    retainedLaunches,
    programClaims: new ProgramPaneClaims({
      rows,
      aliases,
      paneFences,
      agents,
      exits,
      observations
    }),
    terminalHandles,
    paneMove,
    agents,
    exits,
    observations,
    rowTiming,
    programStatus,
    interrupts,
    refresh,
    applier,
    removal,
    commits,
    publisher,
    subscribers,
    attributionDiagnostics
  })
  const structuredStatus = new StructuredStatusIngest({
    rows,
    canonicalStatus,
    commits,
    publisher,
    subscribers
  })
  const structuredChildWork = new StructuredChildWork(
    () => canonicalStatus.store,
    canonicalStatus.subjectsByPane
  )
  const relayedHooks = new RelayedHookIngest({
    rows,
    run,
    aliases,
    rowFiling,
    launchAuthority,
    retainedLaunches,
    paneGate,
    relaySessions,
    observations,
    observedPanes,
    teardown,
    terminals,
    modelWaits,
    attributionDiagnostics,
    applier
  })
  const claudeStatusLine = new ClaudeStatusLineIngest({
    rows,
    aliases,
    stopReplyReads,
    commits,
    persistence,
    publisher,
    subscribers
  })

  return {
    attributionDiagnostics,
    relaySessions,
    retainedLaunches,
    openCodeSessionBinding,
    applier,
    normalizer,
    followUp,
    localHookIngest,
    transcriptPrefetch,
    spool,
    launchIdentity,
    openDialogs,
    terminalStatus,
    structuredStatus,
    structuredChildWork,
    relayedHooks,
    claudeStatusLine,
    evidenceRefresh: refresh
  }
}
