import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import { getTuiAgentRestSignal } from '#shared/agent-status/title/tui-agent-rest-signal'
import type { Automation } from '#shared/automations/automation-definition'
import {
  AUTOMATION_RUN_SIGNED_OUT_CODE,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import {
  findReusableAutomationRun,
  type ReusableAutomationRun
} from '#shared/automations/history/automation-session-reuse'
import { windowsDriveSeparatorKey } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { readCodexPaneAccount } from '../../codex/configuration/homes/codex-pane-account-registry'
import { isStaleCodexPaneRecord } from '../../codex/configuration/homes/codex-stale-pane-accounts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { terminalHoldsProfileClosedToAutomations } from '../../endpoint-profiles/endpoint-profile-launch-env'
import { abortOnEndpointProfilesChangeAnywhere } from '../../endpoint-profiles/endpoint-profile-store'
import { deliverTerminalAgentLaunchPrompt } from '../../runtime/rpc/methods/agent-launch/agent-launch-terminal-prompt'
import { AutomationDispatchRefusedError } from '../dispatch/automation-launch-runner'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import { runOwnHandle } from '../terminal-retention/runtime-run-terminal-retention'
import { requireWorkspaceId } from './automation-existing-workspace'
import type { AutomationLaunchGate } from './automation-launch-gate'
import type { AutomationTerminalAgentLaunch } from './automation-terminal-launch'

const UNREPORTED_IDLE_PROBE_TIMEOUT_MS = 250

async function probeUnreportedPaneIdle(
  runtime: OrcaRuntimeService,
  session: { handle: string; previous: ReusableAutomationRun },
  signal: AbortSignal
): Promise<'idle' | 'busy' | 'fallback'> {
  try {
    const wait = await runtime.parts.input.waitForTerminal(session.handle, {
      condition: 'tui-idle',
      timeoutMs: UNREPORTED_IDLE_PROBE_TIMEOUT_MS,
      signal
    })
    if (wait.satisfied) {
      return 'idle'
    }
    return wait.blockedReason ? 'busy' : 'fallback'
  } catch (error) {
    // A 250 ms timeout without positive blocked/working evidence can happen on idle title-only agents
    // whose weak evidence waits for the 2 s idle poll; open a fresh tab rather than refusing as busy.
    if (error instanceof Error && error.message === 'timeout') {
      return 'fallback'
    }
    if (!signal.aborted && !runOwnHandle(runtime, session.previous)) {
      return 'fallback'
    }
    throw error
  }
}

async function launchedOnAnotherCodexAccount(
  runtime: OrcaRuntimeService,
  agentId: Automation['agentId'],
  ptyId: string
): Promise<boolean> {
  if (agentId !== 'codex') {
    return false
  }
  const record = await readCodexPaneAccount(ptyId)
  return (
    record !== undefined &&
    isStaleCodexPaneRecord(record, runtime.parts.host.requireStore().getSettings())
  )
}

export async function sendToReusableSession(
  runtime: OrcaRuntimeService,
  request: {
    automation: Automation
    run: Pick<AutomationRun, 'id'>
    runs: readonly AutomationRun[]
    text: string
    target: AutomationRepoRunTarget
    gate: AutomationLaunchGate
  },
  workspaceDisplayName: string | null,
  physicalHostId: string
): Promise<AutomationTerminalAgentLaunch | null> {
  const { automation, text } = request
  const agentId = automation.agentId
  if (!isTuiAgent(agentId)) {
    return null
  }
  request.gate.check()
  const worktreeId = requireWorkspaceId(automation)
  const candidate = findReusableAutomationRun({
    automationId: automation.id,
    agentId,
    worktreeId,
    target: {
      hostId: getRepoExecutionHostId(request.target.repo),
      repoId: request.target.repo.id,
      path: request.target.repo.path
    },
    currentRunId: request.run.id,
    runs: request.runs,
    agentStatusForPane: (paneKey) => {
      const row = runtime.parts.agents
        .getAgentStatusRowsForPane(paneKey)
        .filter((entry) => !entry.providerSessionOnly)
        .toSorted((left, right) => right.receivedAt - left.receivedAt)[0]
      if (!row) {
        return undefined
      }
      return {
        ...row,
        freshNonDone:
          row.state === 'done'
            ? true
            : isFreshNonDoneAgentStatus({
                state: row.state,
                updatedAt: row.receivedAt,
                evidenceObservedAt: row.evidenceObservedAt,
                restoredUnconfirmed: row.restoredUnconfirmed,
                ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {})
              })
      }
    },
    liveSession: (previous) => {
      const handle = runOwnHandle(runtime, previous)
      const liveWorktreeId = handle
        ? runtime.parts.records.getTerminalWorktreeIdForHandle(handle)
        : null
      const liveHostId = handle
        ? runtime.parts.launches.getPtyExecutionHostMetadata(
            runtime.parts.records.getTerminalPtyIdForHandle(handle)
          ).executionHostId
        : undefined
      return handle &&
        liveWorktreeId &&
        windowsDriveSeparatorKey(liveWorktreeId) === windowsDriveSeparatorKey(worktreeId) &&
        liveHostId === physicalHostId
        ? { handle, previous }
        : null
    }
  })

  if (candidate.kind === 'none') {
    return null
  }
  const { session } = candidate
  const ptyId = session.previous.terminalPtyId

  if (candidate.kind === 'busy') {
    // A crashed/exited agent can leave a stale busy hook row behind; bare shell opens a fresh tab.
    const foreground = await runtime.parts.agents.readLaunchedAgentForeground(ptyId, agentId)
    request.gate.check()
    if (foreground === 'shell') {
      return null
    }
    throw new AutomationDispatchRefusedError(automationRunFailure('sessionBusy'))
  }

  if (candidate.kind === 'unreported') {
    // Agents with no status or title rest signal cannot settle within the bounded idle probe.
    if (getTuiAgentRestSignal(agentId) === 'none') {
      return null
    }
    const hasOtherProviderAgent = runtime.parts.agents
      .getAgentStatusRowsForPane(session.previous.terminalPaneKey)
      .some(
        (row) =>
          row.providerSessionOnly &&
          row.agentType &&
          row.agentType !== 'unknown' &&
          row.agentType !== agentId
      )
    if (hasOtherProviderAgent) {
      return null
    }
    const foreground = await runtime.parts.agents.readCommandMarkForeground(ptyId, agentId)
    request.gate.check()
    // Without a status row, require exact agent proof so we never paste into bare shells or other programs.
    if (foreground !== 'agent') {
      return null
    }
    const probe = await probeUnreportedPaneIdle(runtime, session, request.gate.signal)
    request.gate.check()
    if (probe === 'fallback') {
      return null
    }
    if (probe === 'busy') {
      throw new AutomationDispatchRefusedError(automationRunFailure('sessionBusy'))
    }
  }

  // Why after the busy checks: a busy stale pane still refuses so one worktree never runs twice;
  // only an idle pane on the account selected before a switch is left for a fresh launch.
  const staleCodexAccount = await launchedOnAnotherCodexAccount(runtime, agentId, ptyId)
  request.gate.check()
  if (staleCodexAccount) {
    return null
  }
  // With saved Claude accounts another one may be selected by now, and this pane would stay signed out.
  if (
    session.previous.errorCode === AUTOMATION_RUN_SIGNED_OUT_CODE &&
    runtime.parts.host.requireStore().getSettings().claudeManagedAccounts?.length
  ) {
    return null
  }

  // A fresh launch starts without the key of a profile now closed to automations. The ready wait can
  // be long: a change from any process after this check aborts every remaining wait and write, up to
  // Enter, and the fresh launch then asks again.
  const profiles = abortOnEndpointProfilesChangeAnywhere()
  let delivered: boolean
  try {
    const closedProfile = await terminalHoldsProfileClosedToAutomations(ptyId)
    request.gate.check()
    if (closedProfile) {
      return null
    }
    delivered = await deliverTerminalAgentLaunchPrompt({
      signal: AbortSignal.any([request.gate.signal, profiles.signal]),
      runtime,
      handle: session.handle,
      agent: agentId,
      freshLaunch: false,
      refuseComposerDraft: true,
      text,
      // Windows cannot prove which agent is foreground; refuse only a proven shell.
      unprovableHost: 'write-unless-shell'
    })
  } finally {
    profiles.dispose()
  }
  if (!delivered) {
    request.gate.check()
    if (profiles.signal.aborted) {
      return null
    }
    if (
      !runOwnHandle(runtime, session.previous) ||
      (await runtime.parts.agents.readLaunchedAgentForeground(ptyId, agentId)) === 'shell'
    ) {
      request.gate.check()
      return null
    }
    request.gate.check()
    throw new AutomationDispatchRefusedError(automationRunFailure('sessionBusy'))
  }

  return {
    workspaceId: worktreeId,
    workspaceDisplayName,
    terminalHandle: session.handle,
    terminalSessionId: session.previous.terminalSessionId,
    terminalPaneKey: session.previous.terminalPaneKey,
    terminalPtyId: session.previous.terminalPtyId
  }
}
