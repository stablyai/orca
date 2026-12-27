import { isLocalHookConnectionId } from '../../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { isResumableTuiAgent } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { hookLeadTurnState } from '../../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { isLocalExecutionHost } from '../../../../shared/execution-host/execution-host'
import { ORCHESTRATION_READINESS_TIMEOUT_MS } from '../../../../shared/orchestration/orchestration-timing-budgets'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { resolveAgentWorkspaceExecutionHostId } from '../../../agent-hooks/observations/restored-status-dead-terminal-sweep'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import { sendRestartContinuePrompt } from '../../orchestration/workers/restart-resume/restart-continue-prompt'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { findPaneSleepingRecord } from '../../session-lifecycle/projection/pane-sleeping-record'
import { storedPaneBindingIn } from '../../session-lifecycle/projection/stored-pane-binding'
import { waitForWorkerAgentReady } from '../wait/launched-agent-composer-readiness'
import { isPtyIdMintedForAnotherWorkspace } from './foreign-pane-bindings'
import { resumesWorkOnRestart } from '#shared/settings/new-work-pause'

type RecoveryHost = {
  runtime: OrcaRuntimeService
  store: Parameters<typeof resolveAgentWorkspaceExecutionHostId>[1] & {
    getSettings(): Parameters<typeof resumesWorkOnRestart>[0]
  }
  probe: (ptyId: string) => Promise<boolean | null>
}

export async function recoverRebootedTerminalTurns(
  host: RecoveryHost,
  turns: readonly EnrichedAgentHookEventPayload[]
): Promise<void> {
  const { runtime, store } = host
  if (!resumesWorkOnRestart(store.getSettings())) {
    return
  }
  await runtime.startupWorkerAuthority.wait([], 120_000)
  if (runtime.startupWorkerAuthority.isPending()) {
    return
  }
  await forEachWithConcurrency(turns, 3, async (row) => {
    try {
      await recoverTurn(host, row)
    } catch (error) {
      console.warn('[terminal] could not recover a turn after reboot', row.paneKey, error)
    }
  })
}

async function recoverTurn(
  { runtime, store, probe }: RecoveryHost,
  row: EnrichedAgentHookEventPayload
): Promise<void> {
  const { paneKey, worktreeId, providerSession, payload } = row
  const agent = payload.agentType
  const key = parsePaneKey(paneKey)
  const turn = hookLeadTurnState(payload)
  if (
    !key ||
    !worktreeId ||
    !providerSession ||
    !isResumableTuiAgent(agent) ||
    !row.restoredUnconfirmed ||
    row.providerSessionOnly ||
    row.paneSleep ||
    row.agentPresence?.ended ||
    !isLocalHookConnectionId(row.connectionId) ||
    row.executionHost === 'shared' ||
    payload.state === 'done' ||
    payload.workingMode ||
    (turn !== 'working' && turn !== 'permission') ||
    !isLocalExecutionHost(resolveAgentWorkspaceExecutionHostId(worktreeId, store))
  ) {
    return
  }
  const pane = { worktreeId, tabId: key.tabId, leafId: key.leafId }
  const binding = () =>
    storedPaneBindingIn(runtime.parts.sessions.getWorkspaceSessionForWorktree(worktreeId), pane)
  const allowed = () =>
    resumesWorkOnRestart(store.getSettings()) &&
    !runtime.getExistingOrchestrationDb()?.dispatchLookup.getActiveDispatchForPane(paneKey)
  const saved = findPaneSleepingRecord(
    runtime.parts.sessions.getWorkspaceSessionForWorktree(worktreeId),
    worktreeId,
    { parentTabId: key.tabId, leafId: key.leafId }
  )?.record
  if (
    saved &&
    (saved.origin === 'worktree-sleep' ||
      !saved.origin ||
      saved.restoreOnTabOpenOnly ||
      saved.agent !== agent ||
      !agentProviderSessionsEqual(agent, saved.providerSession, providerSession))
  ) {
    return
  }
  const old = binding()
  if (
    !old ||
    isRemoteRuntimePtyId(old) ||
    parseAppSshPtyId(old) ||
    isPtyIdMintedForAnotherWorkspace(old, worktreeId) ||
    !allowed() ||
    (await probe(old)) !== false ||
    binding() !== old ||
    !allowed()
  ) {
    return
  }

  // An open in another client may win the pane. Only our own new process gets a prompt.
  let created: RuntimeTerminalCreate | undefined
  const started = await runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane, {
    automatic: true,
    reboot: {
      agent,
      providerSession,
      onResume: (terminal) => {
        created = terminal
      }
    }
  })
  if (
    turn !== 'working' ||
    !created ||
    !started ||
    created.ptyId !== started.id ||
    created.agentResumeUnavailable ||
    !agentProviderSessionsEqual(agent, created.resumeProviderSession, providerSession)
  ) {
    return
  }
  const { handle } = created
  // The prompt writer fences on the raw PTY incarnation. Orchestration prefixes it with the PTY id.
  const expectedBinding = runtime.parts.input.getTerminalPromptRequestBinding(handle)
  if (
    expectedBinding.ptyId !== started.id ||
    (created.incarnationId && created.incarnationId !== expectedBinding.processIncarnation)
  ) {
    return
  }
  const ready = await waitForWorkerAgentReady(runtime, handle, {
    agent,
    reusesTerminal: false,
    creation: created,
    timeoutMs: ORCHESTRATION_READINESS_TIMEOUT_MS
  })
  if (!ready.satisfied || !allowed() || runtime.getTerminalPaneKey(handle) !== paneKey) {
    return
  }
  // A new turn, a permission request, or a different conversation supersedes the cut turn.
  if (
    runtime
      .getAgentStatusRowsForPane(paneKey)
      .some(
        (now) =>
          !now.restoredUnconfirmed &&
          !now.providerSessionOnly &&
          (now.paneSleep ||
            now.agentType !== agent ||
            !now.sessionBoundary ||
            !agentProviderSessionsEqual(agent, now.providerSession, providerSession))
      )
  ) {
    return
  }
  await sendRestartContinuePrompt(
    runtime.parts.input,
    handle,
    AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
    `reboot:${paneKey}:${row.receivedAt}`,
    expectedBinding
  )
}
