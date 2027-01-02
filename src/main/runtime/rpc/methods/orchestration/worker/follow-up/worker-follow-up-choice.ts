/** Which placement a follow-up takes: in place while the worker's agent still runs, reopened in its saved
 *  conversation once closed, or a fresh agent of the same kind. Effect-free except closing a pane Orca owns
 *  whose agent is proven gone, so the replacement never sits beside it. */

import {
  cannotKeepGitHubApart,
  dispatchWithoutGitHub,
  keepsGitHubApart,
  refuseChatOnComputersGitHub
} from '../../../../../orchestration/workers/launch/worker-without-github-mark'
import { customAcpLaunchSpecFor } from '../../../../../../acp/launch/custom-acp-launch-registry'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { isResumableTuiAgent } from '../../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  assertWorkerFollowUpUnclaimed,
  readWorkerResumeSession,
  workerFollowUpClaimed,
  type WorkerResumeSession
} from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { refuseUnsettledWorkerTerminalRelease } from '../../../../../orchestration/db/worker-terminal/worker-terminal-transfer'
import { earlierWork, parseStartOptions } from './worker-earlier-work'
import {
  reopenWorkerChat,
  reopenWorkerTerminal,
  workerChatTabVisible,
  type WorkerFollowUp
} from './worker-follow-up-placement'
import { inspectWorkerTerminal } from '../observation/worker-observation'
import {
  chatAssigneeSessionId,
  observeChatAssignee
} from '../../../../../orchestration/workers/lifecycle/chat-assignee'
import { workerStartOptionsAgent } from '../../../../../orchestration/workers/launch/worker-launch-observation'
import { completeWorkerTerminalRelease } from '../release/worker-release-completion'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { orchestrationTimestampToMs } from '../output/worker-output'
import {
  orchestrationReader,
  readUntilAborted
} from '../../../../../orchestration/db/reader-worker/orchestration-reader-client'

const RELEASE_SETTLE_WAIT_MS = 15_000
const TURN_END_WAIT_MS = 15_000

export type WorkerFollowUpDelivery = 'follow_up' | 'reopened' | 'started_fresh'

/** Around the durable close of a leftover shell: the start owner's last admission check, then word that the close was requested. */
export type LeftoverShellRelease = { admit: () => void; requested: (dispatchId: string) => void }

export type WorkerFollowUpPlacement = {
  delivery: WorkerFollowUpDelivery
  worktreeId: string
  terminal?: string
  agent?: string
  model?: string
  effort?: string
  inheritedLaunchPreferences?: true
  reopensTerminal?: true
  /** Earlier task and report, for a fresh agent that cannot reopen the conversation. */
  earlierWork?: string
  reopen?: WorkerFollowUp['reopen']
  retainedChat?: WorkerFollowUp['retainedChat']
  assertReusable?: WorkerFollowUp['assertReusable']
}

export async function chooseWorkerFollowUpPlacement(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  latest: DispatchContextRow,
  found: WorkerTerminalResourceRow | undefined,
  release: LeftoverShellRelease
): Promise<WorkerFollowUpPlacement> {
  const worker = db.workerDispatches.getWorkerDispatch(found?.origin_dispatch_id ?? latest.id)
  const worktreeId = found?.worktree_id ?? worker?.worktree_id
  if (!worker || !worktreeId) {
    throw notRestartable(latest.id)
  }
  const structured = !!found && isStructuredWorkerHandle(found.terminal_handle)
  const chat = chatAssigneeSessionId(found?.terminal_handle)
  if ((structured || chat) && !getStructuredAgentSessionHost()) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  }
  assertWorkerFollowUpUnclaimed(db, latest.id)
  // A tab that appears during lookup may belong to the user; only a previously open tab can be reused.
  const wasOpen = structured && !released(found) && chatTabOpen(db, found)
  const workspace = await runtime.parts.catalog
    .showManagedTerminalWorkspace(`id:${worktreeId}`)
    .catch(() => null)
  if (!workspace) {
    throw new OrchestrationError(
      'worker_workspace_gone',
      `The workspace Dispatch ${latest.id}'s worker ran in was removed; start a new worker with worker-start. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const options = parseStartOptions(worker.start_options)
  const resource = found && (releaseInProgress(found) ? await settledRelease(db, found) : found)
  const open =
    resource && !structured && !chat && !released(resource)
      ? await openWorkerTerminal(
          runtime,
          db,
          latest.id,
          resource,
          orchestrationTimestampToMs(
            db.workerDispatches.getWorkerDispatch(resource.owner_dispatch_id)?.created_at ??
              latest.created_at
          ),
          release
        )
      : null
  assertWorkerFollowUpUnclaimed(db, latest.id)
  if (resource && chat) {
    refuseUnsettledWorkerTerminalRelease(resource)
    // Orca never reopens a chat it only borrowed.
    if (observeChatAssignee(chat, db).status === 'exited') {
      throw notRestartable(latest.id)
    }
    return { delivery: 'follow_up', worktreeId, terminal: resource.terminal_handle }
  }
  if (resource && structured) {
    refuseUnsettledWorkerTerminalRelease(resource)
    const handle = resource.terminal_handle
    const retainedChat = { resourceId: found.id, ownerDispatchId: found.owner_dispatch_id, handle }
    const chatAgent = options.agent ?? workerStartOptionsAgent(worker.start_options) ?? undefined
    const assertReusable = (isAway: boolean) => {
      if (isAway && !keepsGitHubApart('structured', chatAgent)) {
        throw cannotKeepGitHubApart(chatAgent)
      }
      refusePersonsRunningChat(db, handle, latest.id, isAway)
    }
    assertReusable(false)
    if (!released(resource) && wasOpen && chatTabOpen(db, resource)) {
      return {
        delivery: 'follow_up',
        worktreeId,
        terminal: handle,
        assertReusable,
        ...(resource.ownership_state === 'owned' ? { retainedChat } : {})
      }
    }
    // A follow-up into an open chat launches nothing, so only its effective launch names the agent.
    return {
      delivery: 'reopened',
      worktreeId,
      assertReusable,
      ...(chatAgent && (isTuiAgent(chatAgent) || customAcpLaunchSpecFor(chatAgent))
        ? { agent: chatAgent }
        : {}),
      ...(released(resource) || resource.ownership_state !== 'owned'
        ? { reopen: () => reopenWorkerChat(runtime, db, handle, !released(resource)) }
        : { retainedChat })
    }
  }
  if (open) {
    return { delivery: 'follow_up', worktreeId, terminal: open }
  }
  // Read after any close above, which saves the conversation the pane last reported.
  const session = readWorkerResumeSession(
    resource && db.workerTerminals.getWorkerTerminalResource(resource.id)
  )
  if (session && isResumableTuiAgent(session.agent)) {
    const userTab = await userTabHoldingSession(runtime, session)
    return userTab
      ? { delivery: 'follow_up', worktreeId, terminal: userTab }
      : {
          delivery: 'reopened',
          worktreeId,
          agent: session.agent,
          ...inheritedLaunchPreferencesFor(session.agent, options),
          reopensTerminal: true,
          earlierWork: earlierWork(db, latest),
          reopen: (dispatchId, launchPreferences) =>
            reopenWorkerTerminal(
              runtime.parts.mobileTerminals,
              worktreeId,
              // Only this follow-up carries work. A manual reopen or restart must not replay it.
              session.agent === 'codebuddy'
                ? { ...session, workerDispatchId: dispatchId }
                : session,
              dispatchId,
              launchPreferences
            )
        }
  }
  if (!options.agent) {
    throw notRestartable(latest.id)
  }
  return {
    delivery: 'started_fresh',
    worktreeId,
    agent: options.agent,
    ...inheritedLaunchPreferencesFor(options.agent, options),
    earlierWork: earlierWork(db, latest)
  }
}

function inheritedLaunchPreferencesFor(
  agent: string,
  options: ReturnType<typeof parseStartOptions>
): Pick<WorkerFollowUpPlacement, 'model' | 'effort' | 'inheritedLaunchPreferences'> {
  if (options.agent !== agent || (!options.model && !options.effort)) {
    return {}
  }
  return {
    ...(options.model ? { model: options.model } : {}),
    ...(options.effort ? { effort: options.effort } : {}),
    inheritedLaunchPreferences: true
  }
}

/** The handle a follow-up takes in place, or null once its agent is proven gone; never a guess. */
async function openWorkerTerminal(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  followUpOf: string,
  resource: WorkerTerminalResourceRow,
  attachedAtMs: number,
  release: LeftoverShellRelease
): Promise<string | null> {
  const deadline = Date.now() + TURN_END_WAIT_MS
  let current = resource
  for (;;) {
    if (releaseInProgress(current)) {
      current = await settledRelease(db, current)
    }
    if (released(current)) {
      return null
    }
    refuseUnsettledWorkerTerminalRelease(current)
    const inspected = await inspectWorkerTerminal(runtime, db, current.owner_dispatch_id)
    if (inspected.status === 'unverifiable') {
      throw unverifiable(resource.owner_dispatch_id, inspected.reason ?? 'unknown')
    }
    // A changed or unread identity proves nothing about the recorded process either.
    if (['missing', 'unattached', 'identity_changed'].includes(inspected.status)) {
      // Before a restart restores its terminals, a worker that still runs has no handle yet.
      const process = resource.process_incarnation
        ? await runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(
            resource.process_incarnation,
            resource.host_scope
          )
        : 'unverifiable'
      if (process !== 'exited') {
        throw unverifiable(resource.owner_dispatch_id, `its process is ${process}`)
      }
      return null
    }
    const owned = current.ownership_state === 'owned'
    const live = inspected.status === 'live' ? inspected.terminalHandle : null
    if (!live) {
      if (inspected.status === 'exited' && owned) {
        await releaseLeftoverShell(
          runtime,
          db,
          current,
          inspected.terminalHandle ?? current.terminal_handle,
          followUpOf,
          release
        )
      }
      return null
    }
    // Read before presence, so a turn ending in between is read again.
    const inTurn = runtime.parts.workers.isWorkerAgentInTurn(current)
    if (await runtime.parts.agents.isTerminalRunningAgent(live)) {
      return live
    }
    // A worker that just reported may still be finishing its turn; wait unless its agent is proven gone.
    const hookPresence = await runtime.parts.agents
      .checkTerminalAgentPresence(live, attachedAtMs)
      .catch(() => null)
    const agentStillRunning = hookPresence === 'live' || (inTurn && hookPresence !== 'exited')
    if (agentStillRunning && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        continue
      }
      const signal = AbortSignal.timeout(remaining)
      const state = await readUntilAborted(
        orchestrationReader().read(db, 'workerLineageRows', { dispatchIds: [followUpOf] }, signal),
        signal
      ).catch(() => null)
      if (!state && signal.aborted) {
        continue
      }
      const claimed = state?.followUpIds.get(followUpOf)
      if (claimed) {
        throw workerFollowUpClaimed(followUpOf, claimed)
      }
      const refreshed = state?.lineages.get(followUpOf)?.resource
      if (
        refreshed?.id !== resource.id ||
        refreshed.owner_dispatch_id !== resource.owner_dispatch_id ||
        refreshed.process_incarnation !== resource.process_incarnation ||
        refreshed.host_scope !== resource.host_scope
      ) {
        throw unverifiable(
          resource.owner_dispatch_id,
          'its terminal custody could not be confirmed'
        )
      }
      current = refreshed
      continue
    }
    const confirmed = await confirmLiveTerminalWithoutAgent(
      runtime,
      live,
      inspected.terminal?.incarnationId ?? null,
      hookPresence,
      agentStillRunning
    )
    if (confirmed === 'agent') {
      return live
    }
    if (confirmed !== 'exited') {
      throw unverifiable(resource.owner_dispatch_id, confirmed.reason)
    }
    if (owned) {
      await releaseLeftoverShell(runtime, db, current, live, followUpOf, release)
    }
    return null
  }
}

/** Confirm a live terminal whose cached presence read negative is actually a leftover shell before closing it. */
async function confirmLiveTerminalWithoutAgent(
  runtime: OrcaRuntimeService,
  handle: string,
  expectedIncarnationId: string | null,
  hookPresence: 'live' | 'unverifiable' | 'exited' | null,
  agentStillRunning: boolean
): Promise<'agent' | 'exited' | { reason: string }> {
  const inspected = await runtime.parts.queries
    .inspectTerminalProcess(handle, {
      ...(expectedIncarnationId ? { expectedIncarnationId } : {}),
      scanChildProcesses: true
    })
    .catch(() => null)
  if (
    inspected?.foregroundProcess &&
    (await runtime.parts.agents.isTerminalRunningAgent(handle, {
      foregroundProcess: inspected.foregroundProcess,
      retryForegroundWrappers: false
    }))
  ) {
    return 'agent'
  }
  const evidence = inspected?.foregroundProcessEvidence
  if (hookPresence === 'exited' || evidence?.verdict === 'exited') {
    return 'exited'
  }
  // A stale in-turn signal yields only to a proven idle shell; otherwise keep the live terminal.
  if (agentStillRunning) {
    return hookPresence !== 'live' && inspected?.idleShellProven ? 'exited' : 'agent'
  }
  if (!inspected) {
    return { reason: 'its foreground process could not be read' }
  }
  if (evidence?.verdict === 'live' || inspected.idleShellProven) {
    // POSIX leaves foregroundProcess null when only the shell is in front; a non-shell program is not a leftover shell.
    return !inspected.foregroundProcess || isShellProcess(inspected.foregroundProcess)
      ? 'exited'
      : { reason: `foreground process: ${inspected.foregroundProcess}` }
  }
  const failedRead =
    evidence?.reason === 'windows_ssh_foreground_unavailable' ? undefined : evidence?.reason
  const reason = inspected.reason ?? failedRead
  if (reason || !inspected.foregroundProcess) {
    return { reason: reason ?? 'its foreground process could not be read' }
  }
  if (
    isShellProcess(inspected.foregroundProcess) &&
    inspected.childProcessEvidence !== 'children'
  ) {
    return 'exited'
  }
  return { reason: `foreground process: ${inspected.foregroundProcess}` }
}

/** The agent exited and left Orca's shell behind: close it the way worker-release does before replacing it. */
async function releaseLeftoverShell(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  observed: WorkerTerminalResourceRow,
  handle: string,
  followUpOf: string,
  release: LeftoverShellRelease
): Promise<void> {
  release.admit()
  const dispatchId = observed.owner_dispatch_id
  const requested = db.terminalReleases.requestWorkerTerminalRelease(dispatchId, {
    leftoverShell: { followUpOf, observed, handle, runtime }
  })
  if (requested.disposition === 'retained') {
    throw unverifiable(dispatchId, 'the leftover terminal could not be released')
  }
  if (requested.disposition === 'requested') {
    release.requested(dispatchId)
    const completed = await completeWorkerTerminalRelease({
      runtime,
      db,
      dispatchId,
      resource: requested.resource,
      keepBound: true
    })
    if (completed.state !== 'released' && completed.state !== 'already_released') {
      throw unverifiable(dispatchId, 'the leftover terminal release did not settle')
    }
  }
}

/** A close in progress is final; wait it out so the worker is reopened rather than fought over. */
async function settledRelease(
  db: OrchestrationDb,
  resource: WorkerTerminalResourceRow
): Promise<WorkerTerminalResourceRow> {
  const deadline = Date.now() + RELEASE_SETTLE_WAIT_MS
  let current = resource
  while (releaseInProgress(current) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    current = db.workerTerminals.getWorkerTerminalResource(resource.id) ?? current
  }
  return current
}

function releaseInProgress(resource: WorkerTerminalResourceRow): boolean {
  return resource.release_state === 'requested' || resource.release_state === 'releasing'
}

function released(resource: WorkerTerminalResourceRow): boolean {
  return resource.ownership_state === 'released' || resource.release_state === 'released'
}

function refusePersonsRunningChat(
  db: OrchestrationDb,
  handle: string,
  dispatchId: string,
  isAway: boolean
): void {
  const identity =
    (isAway || dispatchWithoutGitHub(db, dispatchId)) && resolveStructuredWorkerIdentity(handle, db)
  const running = identity && structuredWorkerSession(identity)
  if (running && running.kind === 'here') {
    refuseChatOnComputersGitHub(running.sessionId, dispatchId)
  }
}

function chatTabOpen(db: OrchestrationDb, resource: WorkerTerminalResourceRow): boolean {
  const identity = resolveStructuredWorkerIdentity(resource.terminal_handle, db)
  const host = getStructuredAgentSessionHost()
  const running = identity && structuredWorkerSession(identity)
  return running?.kind === 'here' && !!host && workerChatTabVisible(host, running)
}

/** The user resumed the conversation in a tab of their own: the follow-up goes there and the tab stays theirs. */
export async function userTabHoldingSession(
  runtime: OrcaRuntimeService,
  session: WorkerResumeSession
): Promise<string | undefined> {
  for (const row of runtime.parts.agents.getAgentRowsForProviderSession(
    session.agent,
    session.providerSession
  )) {
    const handle =
      row.agentType === session.agent &&
      !row.structuredHost &&
      agentProviderSessionsEqual(session.agent, row.providerSession, session.providerSession)
        ? runtime.parts.records.getTerminalHandleForPaneKey(row.paneKey)
        : null
    if (handle && (await runtime.parts.agents.isTerminalRunningAgent(handle))) {
      return handle
    }
  }
  return undefined
}

function unverifiable(dispatchId: string, reason: string): OrchestrationError {
  return new OrchestrationError(
    'worker_unverifiable',
    `Orca cannot tell whether Dispatch ${dispatchId}'s worker still runs (${reason}), so it starts no second one. Send again once worker-show reads it, or start a new worker if it stays unreadable. No effects were applied.`,
    { effectsApplied: false }
  )
}

function notRestartable(dispatchId: string): OrchestrationError {
  return new OrchestrationError(
    'worker_not_restartable',
    `Dispatch ${dispatchId} has no worker Orca started that it can continue; start a new worker with worker-start. No effects were applied.`,
    { effectsApplied: false }
  )
}
