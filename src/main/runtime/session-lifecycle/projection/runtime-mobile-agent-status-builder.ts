import { normalizeCompatibleAgentStatusEntryForOwner } from '#shared/agent-status/title/agent-title-owner'
import {
  pickHostTurnEnd,
  type AgentStatusEntry,
  type HostTurnEndFacts
} from '#shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  ptyStatusEvidenceAt,
  renewRuntimeMobileAgentStatusFromPtyTitle,
  resolveRuntimeHookLiveAgentRow
} from './runtime-mobile-agent-status-projection'
import {
  readMobilePaneStatusInputs,
  type MobilePaneStatusInputs,
  type RuntimeMobileAgentStatusHost
} from './mobile-pane-status-inputs'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  restoredShellHoldEvidenceAt,
  type RuntimeAgentRowSnapshot
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { restatedShownDone } from './restated-shown-done'
import { restatedSegmentAgentType } from './restated-segment-agent-type'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'

/** One pane's status, from the strongest evidence that still describes its current process. */
export function buildRuntimeMobileAgentStatus(
  pty: RuntimePtyWorktreeRecord | null,
  tab: RuntimeMobileSessionTerminalTab,
  terminalHandle: string | null,
  retained: RuntimeAgentRowSnapshot | null,
  getHookRowsForPane: (paneKey: string) => AgentStatusIpcPayload[],
  host: RuntimeMobileAgentStatusHost
): { agentStatus: AgentStatusEntry } | Record<string, never> {
  const inputs = readMobilePaneStatusInputs(
    pty,
    tab,
    terminalHandle,
    retained,
    getHookRowsForPane,
    host
  )
  if (!inputs) {
    return {}
  }
  return {
    agentStatus:
      earlierProcessStatus(inputs, host) ??
      liveHookStatus(inputs) ??
      heldRestoredShellsStatus(inputs, host) ??
      restoredTurnStatus(inputs, host) ??
      titleStatus(inputs)
  }
}

/** Why: evidence from before main started this process describes an earlier one, so a fresh
 *  shell after a restore must not wear that turn's state. An attached process has no start here,
 *  and a relay replay that restamps receivedAt later only keeps the status as it was. */
function earlierProcessStatus(
  inputs: MobilePaneStatusInputs,
  host: RuntimeMobileAgentStatusHost
): AgentStatusEntry | null {
  const { pty, leaf, shownTurn } = inputs
  const ptyId = pty?.ptyId ?? leaf?.ptyId
  const processStartedAt = ptyId ? host.getPtyProcessStartedAtEpochMs?.(ptyId) : null
  return processStartedAt != null &&
    shownTurn &&
    inputs.newestHookEvidenceAt < processStartedAt &&
    !pty?.lastAgentStatus &&
    !leaf?.lastAgentStatus
    ? identityOnlyStatus(inputs, processStartedAt, shownTurn)
    : null
}

/** Prefer OSC 9999 state/prompt/agent so hook-only transitions surface (#7970). */
function liveHookStatus(inputs: MobilePaneStatusInputs): AgentStatusEntry | null {
  const { pty } = inputs
  const row =
    inputs.retained ??
    resolveRuntimeHookLiveAgentRow(inputs.hookRow.live, pty, inputs.hasNonAgentTitle)
  if (!row) {
    return null
  }
  const status = ownedStatus(inputs, {
    ...row.payload,
    // Keep prompt replays separate from the observation clock used by paired desktops.
    ...(row.payload.interactivePrompt && row.observation
      ? { interactivePromptObservation: row.observation }
      : {}),
    updatedAt: row.updatedAt,
    ...(row.evidenceObservedAt !== undefined ? { evidenceObservedAt: row.evidenceObservedAt } : {}),
    stateStartedAt: row.stateStartedAt,
    ...(row.personSentAt !== undefined ? { personSentAt: row.personSentAt } : {}),
    ...(row.promptInteractionDigest && { promptInteractionDigest: row.promptInteractionDigest }),
    ...pickHostTurnEnd(row),
    ...inputs.rowFields,
    ...worktreeField(pty?.worktreeId ?? row.worktreeId),
    ...(row.programStatus ? { programStatus: row.programStatus } : {}),
    ...(row.paneSleep ? { paneSleep: row.paneSleep } : {})
  })
  // A live question outranks only the shell title that currently obscures it.
  return row.paneSleep
    ? status
    : renewRuntimeMobileAgentStatusFromPtyTitle(status, pty, {
        preserveQuestionUnderShellTitle: true
      })
}

/** A restored hold on background shells stands as current on its screen's evidence, unless a shell title says Claude quit. */
function heldRestoredShellsStatus(
  inputs: MobilePaneStatusInputs,
  host: RuntimeMobileAgentStatusHost
): AgentStatusEntry | null {
  const { pty, leaf } = inputs
  const { restored } = inputs.hookRow
  const ptyId = pty?.ptyId ?? leaf?.ptyId
  if (!restored || !ptyId || terminalTitleBlocksExplicitAgentStatus(inputs.paneTitle)) {
    return null
  }
  const evidenceObservedAt = restoredShellHoldEvidenceAt(
    {
      ...restored.payload,
      restoredUnconfirmed: true,
      receivedAt: restored.updatedAt,
      evidenceObservedAt: restored.evidenceObservedAt
    },
    () => host.readBackgroundShells?.(ptyId) ?? 'gone'
  )
  if (evidenceObservedAt === null) {
    return null
  }
  return ownedStatus(inputs, {
    ...restored.payload,
    updatedAt: restored.updatedAt,
    evidenceObservedAt,
    stateStartedAt: restored.stateStartedAt,
    ...pickHostTurnEnd(restored),
    ...inputs.rowFields,
    ...worktreeField(pty?.worktreeId ?? restored.worktreeId),
    ...(restored.programStatus ? { programStatus: restored.programStatus } : {})
  })
}

/** Restored turns are unverifiable: retain original date and omit question fields (#12346). */
function restoredTurnStatus(
  inputs: MobilePaneStatusInputs,
  host: RuntimeMobileAgentStatusHost
): AgentStatusEntry | null {
  const { pty, leaf } = inputs
  const { restored } = inputs.hookRow
  if (!restored || pty?.lastAgentStatus) {
    return null
  }
  const titleObservedAt =
    pty?.lastOscTitleEpochMs ?? host.getPtyTitleObservedAtEpochMs?.(leaf?.ptyId ?? null) ?? 0
  if (
    terminalTitleBlocksExplicitAgentStatus(inputs.paneTitle) &&
    titleObservedAt >= restored.updatedAt
  ) {
    // Later shell evidence keeps identity only; showing Done would claim an unseen completion.
    return identityOnlyStatus(inputs, titleObservedAt, restored)
  }
  return ownedStatus(inputs, {
    state: restored.payload.state,
    prompt: restored.payload.prompt,
    updatedAt: restored.updatedAt,
    stateStartedAt: restored.stateStartedAt,
    restoredUnconfirmed: true,
    ...agentTypeField(inputs.ownerAgent ?? restored.payload.agentType),
    ...inputs.rowFields,
    ...worktreeField(pty?.worktreeId ?? restored.worktreeId)
  })
}

/** Rejected/stale/resume hook evidence proves identity only; title-derived done retires exited cards. */
function titleStatus(inputs: MobilePaneStatusInputs): AgentStatusEntry {
  const { pty, hookRow, paneTitle, shownTurn } = inputs
  // Date it by title evidence, not lastOutputAt, or every output byte outranks clients' live status.
  const evidenceAt = pty?.lastOscTitleEpochMs ?? hookRow.providerSessionReceivedAt ?? Date.now()
  const ownerAgent = inputs.ownerAgent ?? undefined
  const state =
    pty?.lastAgentStatus === 'working'
      ? 'working'
      : pty?.lastAgentStatus === 'permission'
        ? 'blocked'
        : 'done'
  // Why: with no working title since the shown Done, this Done is the agent quitting or
  // relaunching, not a new turn end (#46569); restate it so clients don't announce it again.
  const restatedDone =
    state === 'done'
      ? restatedShownDone(shownTurn, pty?.lastAgentStatusWorkingStartedAtEpochMs ?? null)
      : null
  // Why: a title Done that no working status ended, title or hook, is an agent starting or leaving at rest; clients never announce a boundary.
  // A stale-spinner clear is no turn end either, as host push already treats it.
  const shownState = shownTurn && ('payload' in shownTurn ? shownTurn.payload : shownTurn).state
  const atRest =
    state === 'done' &&
    !restatedDone &&
    pty?.lastAgentStatusEndedTurn !== true &&
    (!shownState || shownState === 'done')
  // An idle session outlives hook freshness, but a shell title means the agent has quit (#26191).
  const model =
    ownerAgent &&
    hookRow.model?.agentType === ownerAgent &&
    !terminalTitleBlocksExplicitAgentStatus(paneTitle)
      ? hookRow.model
      : null
  return {
    state,
    prompt: '',
    updatedAt: pty ? ptyStatusEvidenceAt(pty, evidenceAt) : evidenceAt,
    stateStartedAt: pty?.lastAgentStatusStartedAtEpochMs ?? evidenceAt,
    ...restatedDone,
    ...(atRest ? { sessionBoundary: true } : {}),
    ...agentTypeField(
      ownerAgent ?? restatedSegmentAgentType(restatedDone ? shownTurn : null, paneTitle)
    ),
    ...(model
      ? {
          model: model.model,
          ...(model.modelSwitchCommand ? { modelSwitchCommand: model.modelSwitchCommand } : {})
        }
      : {}),
    ...inputs.rowFields,
    ...worktreeField(pty?.worktreeId)
  }
}

/** Why the superseded turn's own start: a client that saw it reads this as a replay, not a new
 *  completion to announce. Only updatedAt advances, so the client's copy cannot outrank it. */
function identityOnlyStatus(
  inputs: MobilePaneStatusInputs,
  updatedAt: number,
  supersededTurn: { stateStartedAt: number } & HostTurnEndFacts
): AgentStatusEntry {
  const { pty, leaf, hookRow } = inputs
  return ownedStatus(inputs, {
    state: 'done',
    prompt: '',
    updatedAt,
    stateStartedAt: supersededTurn.stateStartedAt,
    ...pickHostTurnEnd(supersededTurn),
    // Why: clients render an unverifiable row as no status yet keep its identity, so native
    // chat still finds the session; clients that cannot read it get the legacy `done`.
    restoredUnconfirmed: true,
    ...agentTypeField(inputs.ownerAgent ?? hookRow.agentType ?? hookRow.providerSessionAgentType),
    ...inputs.rowFields,
    ...worktreeField(pty?.worktreeId ?? leaf?.worktreeId)
  })
}

function ownedStatus(inputs: MobilePaneStatusInputs, status: AgentStatusEntry): AgentStatusEntry {
  return normalizeCompatibleAgentStatusEntryForOwner(status, inputs.ownerAgent, inputs.ownerOptions)
}

function agentTypeField(agentType: AgentStatusEntry['agentType'] | null) {
  return agentType ? { agentType } : {}
}

function worktreeField(worktreeId: string | undefined) {
  return worktreeId ? { worktreeId } : {}
}
