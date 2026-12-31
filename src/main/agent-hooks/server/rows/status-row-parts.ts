import { createHookListenerState } from '#shared/agent-hook-listener/listener-state'
import {
  AgentStatusObservationSequencer,
  createAgentStatusAuthorityId
} from '#shared/agent-status/contracts/agent-status-observation'
import { ClaudePaneContinuations } from '../claude/claude-pane-continuations'
import { PaneClaudeAgentViews } from '../claude/pane-claude-agent-views'
import type { AgentExitEvidence } from '../exits/agent-exit-evidence'
import { AgentExits } from '../exits/agent-exits'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { LocalHookNormalizer } from '../ingest/local-hook-normalizer'
import { LaunchAuthority } from '../panes/launch-authority'
import { PaneKeyAliases } from '../panes/pane-key-aliases'
import { TerminalPaneHost } from '../panes/terminal-pane-host'
import { LastStatusDocument } from '../persistence/last-status-document'
import { LastStatusRestore } from '../persistence/last-status-restore'
import { RevisionedMap } from '../persistence/revisioned-map'
import { StatusPersistence } from '../persistence/status-persistence'
import { PaneProgramStatus } from '../program-status/pane-program-status'
import { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import { HookServerRun } from '../transport/hook-server-run'
import { AssistantMessageRetries } from '../turns/assistant-message-retries'
import { ChildWorkExpiry } from '../turns/child-work-expiry'
import { ClaudeHelperKills } from '../turns/claude-helper-kills'
import { HookTranscriptPolls } from '../turns/hook-transcript-polls'
import { InterruptInference } from '../turns/interrupt-inference'
import { PendingHookReads } from '../turns/pending-hook-reads'
import { QuestionAnsweredInference } from '../turns/question-answered-inference'
import { StopReplyReads } from '../turns/stop-reply-reads'
import { TerminalModelWaits } from '../turns/terminal-model-waits'
import { CanonicalStatusRows } from './canonical-status-rows'
import { CliWriterExecutions } from './cli-writer-executions'
import { ConnectionWatermarks } from './connection-watermarks'
import { HookRowWorkspaceFiling } from './hook-row-workspace-filing'
import { HookStatusRows } from './hook-status-rows'
import { PromptSentTelemetry } from './prompt-sent-telemetry'
import type { OpenDialogRenewals } from './open-dialog-renewals'
import { ProviderSessionStatusRows } from './provider-session-status-rows'
import { RuntimeObservedPanes } from './runtime-observed-panes'
import { StatusPublisher } from './status-publisher'
import { StatusReads } from './status-reads'
import { StatusRowCommits } from './status-row-commits'
import { StatusRowIdentities } from './status-row-identities'
import { StatusRowTiming } from './status-row-timing'
import { StatusRowWriter } from './status-row-writer'
import { StatusSubscribers } from './status-subscribers'
import { TerminalHandlePanes } from './terminal-handle-panes'

export type StatusRowParts = ReturnType<typeof createStatusRowParts>

/** What the rows' followers call on collaborators built after them. */
type LaterParts = {
  apply: AgentStatusApplier['apply']
  restate: AgentStatusApplier['restate']
  normalize: LocalHookNormalizer['normalize']
  ownerLoaded: () => boolean
  followOpenDialog: OpenDialogRenewals['followRow']
}

/** Builds the panes' status rows with everything that is saved, published or still read behind them.
 *  A closure stands in where two collaborators need each other. */
export function createStatusRowParts({
  apply,
  restate,
  normalize,
  ownerLoaded,
  followOpenDialog
}: LaterParts) {
  const run = new HookServerRun()
  const aliases = new PaneKeyAliases()
  const canonicalStatus = new CanonicalStatusRows()
  const subscribers = new StatusSubscribers()
  const terminals = new TerminalPaneHost()
  const watermarks = new ConnectionWatermarks()
  const observedPanes = new RuntimeObservedPanes()
  const terminalHandles = new TerminalHandlePanes()
  const promptSent = new PromptSentTelemetry()
  const cliWriters = new CliWriterExecutions()
  const rowFiling = new HookRowWorkspaceFiling()
  const localHooks = new LocalHookAdmission((paneKey) => aliases.resolve(paneKey))

  // Rows, and what is saved of them.
  const rows = new HookStatusRows(
    createHookListenerState({
      nextListingOrder: canonicalStatus.nextListingOrder,
      isCanonicalPaneKey: (paneKey) => canonicalStatus.subjectsByPane.has(paneKey),
      prepareRow: (entry, previous) => identities.prepareRow(entry, previous),
      rowChanged: (key, entry) => identities.rowChanged(key, entry),
      onMutation: (key, before, after) => persistence.noteRow(key, before, after)
    })
  )
  const { state } = rows
  const savesChanges = (): boolean => persistence.savesChanges()
  const launchAuthority = new LaunchAuthority(
    state.lastStatusByPaneKey,
    (paneKey) => aliases.resolve(paneKey),
    savesChanges
  )
  const exitEvidence = new RevisionedMap<string, AgentExitEvidence>(savesChanges)
  const exits = new AgentExits(exitEvidence, aliases, () => persistence.schedule())
  const lastStatusRestore = new LastStatusRestore({
    state,
    aliases,
    authority: launchAuthority,
    exits: exitEvidence,
    connectionWatermarks: watermarks,
    placementKeepsRow: (row) => terminals.keepsRow(row)
  })
  const persistence: StatusPersistence = new StatusPersistence({
    statusHooksEnabled: () => run.statusHooksEnabled,
    authority: launchAuthority,
    exits: exitEvidence,
    document: new LastStatusDocument({
      rows: state.lastStatusByPaneKey,
      claudeRosters: state.claudeSubagentRosterByPaneKey,
      authority: launchAuthority,
      exits: exitEvidence,
      placementKeepsRow: (row) => terminals.keepsRow(row),
      turnBootOf: (row) => lastStatusRestore.turnBootOf(row)
    })
  })
  // Main sequences HTTP, relay and OSC observations for local, WSL and SSH panes.
  const observations = new AgentStatusObservationSequencer(
    createAgentStatusAuthorityId('main-agent-hooks')
  )
  const rowTiming = new StatusRowTiming(state.lastStatusByPaneKey, observations)
  const programStatus = new PaneProgramStatus(aliases, rows, (paneKey) =>
    publisher.republishFacet(paneKey)
  )
  const { facets } = programStatus
  const waitReasons = new PaneWaitReasons(aliases, rows, (paneKey) =>
    publisher.republishWaitReason(paneKey)
  )
  const publisher = new StatusPublisher(rows, facets, waitReasons, subscribers)

  // Work that waits behind a row, and what may restate it.
  const statusHooksEnabled = (): boolean => run.statusHooksEnabled
  const continuations = new ClaudePaneContinuations({ rows, aliases, run, terminals, exits, apply })
  const helperKills = new ClaudeHelperKills({
    rows,
    publisher,
    localHooks,
    run,
    ownerLoaded,
    restate
  })
  const childWorkExpiry = new ChildWorkExpiry(state, run, restate)
  const modelWaits = new TerminalModelWaits(state.lastStatusByPaneKey, {
    resolvePaneKey: (paneKey) => aliases.resolve(paneKey),
    screenCheck: () => terminals.lifecycle?.modelWaitElapsed
  })
  const transcriptPolls = new HookTranscriptPolls(state, {
    serverOpen: () => run.isOpen,
    statusHooksEnabled,
    env: () => run.env,
    localHooks,
    apply
  })
  const stopReplyReads = new StopReplyReads(state, {
    hooksFence: () => run.fence(),
    localHooks,
    restate
  })
  const questionAnswers = new QuestionAnsweredInference(state, { restate })
  const interrupts = new InterruptInference(state, {
    statusHooksEnabled,
    isStopping: (paneKey) => terminals.isStopping(paneKey),
    inferQuestionAnswered: (request) => questionAnswers.infer(request),
    claimedRunRestedWithoutResult: (paneKey) =>
      facets.claimedRunRestedWithoutResult(paneKey, 'claude'),
    landHeldStop: (paneKey) => programStatus.heldStops.land(paneKey),
    restate
  })
  const assistantMessageRetries = new AssistantMessageRetries(state.lastStatusByPaneKey, {
    serverOpen: () => run.isOpen,
    statusHooksEnabled,
    localHooks,
    cancelPending: (paneKey) => pendingReads.cancelReply(paneKey),
    normalize,
    apply: (event, onAccepted) => apply(event, { onAccepted })
  })
  const pendingReads = new PendingHookReads({
    assistantMessageRetries,
    stopReplyReads,
    transcriptPolls,
    helperKills,
    interrupts
  })
  const identities = new StatusRowIdentities({
    statusFile: persistence,
    rows,
    canonicalStatus,
    transcriptPolls,
    publisher
  })
  const { agents: agentIdentities } = identities

  // Readers, and whatever follows each row's commit.
  const reads = new StatusReads(
    rows,
    canonicalStatus,
    facets,
    waitReasons,
    agentIdentities,
    terminalHandles
  )
  const providerSessionRows = new ProviderSessionStatusRows({
    snapshot: () => reads.snapshot(),
    snapshotForPane: (paneKey) => reads.forPane(paneKey)
  })
  const claudeViews = new PaneClaudeAgentViews(state.lastStatusByPaneKey, {
    resolvePaneKey: (paneKey) => aliases.resolve(paneKey),
    statusForPane: (paneKey) => reads.forPane(paneKey),
    statusHooksEnabled,
    statusHydrationFailed: () => lastStatusRestore.failed
  })
  const commits = new StatusRowCommits({
    claudeContinuations: continuations,
    helperKills,
    childWorkExpiry,
    claudeViews,
    terminalHandles,
    providerSessionRows,
    openDialogs: { followRow: followOpenDialog },
    subscribers
  })
  const writer = new StatusRowWriter({
    rows,
    observedPanes,
    commits,
    persistence,
    waitReasons,
    publisher
  })

  return {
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
    lastStatusRestore,
    persistence,
    observations,
    rowTiming,
    programStatus,
    waitReasons,
    publisher,
    continuations,
    helperKills,
    childWorkExpiry,
    modelWaits,
    transcriptPolls,
    stopReplyReads,
    questionAnswers,
    interrupts,
    assistantMessageRetries,
    pendingReads,
    identities,
    reads,
    providerSessionRows,
    claudeViews,
    commits,
    writer,
    facets,
    agentIdentities
  }
}
