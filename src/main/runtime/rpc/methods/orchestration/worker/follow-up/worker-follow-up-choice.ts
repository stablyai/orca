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
  type WorkerResumeSession
} from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { readCloudWorker } from '../../../../../orchestration/workers/cloud/cloud-worker'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { DispatchContextRow } from '../../../../../orchestration/db/orchestration-records'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { WorkerTerminalReplacement } from '../../../../../orchestration/db/worker-dispatch/worker-terminal-claim'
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
import { confirmTerminalAgent } from '../start/placement/explicit-worker-terminal-validation'
import { completeWorkerTerminalRelease } from '../release/worker-release-completion'

const RELEASE_SETTLE_WAIT_MS = 15_000
const TURN_END_WAIT_MS = 15_000
const TURN_END_POLL_MS = 1_000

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
  if (readCloudWorker(worker.start_options)) {
    throw new OrchestrationError(
      'worker_not_restartable',
      `Dispatch ${latest.id} ran in the cloud and has reported, so it takes no follow-up; start a new cloud worker with worker-start --cloud "<why>". No effects were applied.`,
      { effectsApplied: false }
    )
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
  const open =
    resource && !released(resource)
      ? await openWorkerTerminal(runtime, db, latest.id, resource, release)
      : null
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
  release: LeftoverShellRelease
): Promise<string | null> {
  const inspected = await inspectWorkerTerminal(runtime, db, resource.owner_dispatch_id)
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
  const live = inspected.status === 'live' ? inspected.terminalHandle : null
  if (live && (await agentStillInTerminal(runtime, resource, live))) {
    return live
  }
  if ((live || inspected.status === 'exited') && resource.ownership_state === 'owned') {
    await releaseLeftoverShell(
      runtime,
      db,
      resource.owner_dispatch_id,
      { followUpOf, handle: live ?? undefined, runtime },
      release
    )
  }
  return null
}

/** A missed read is no exit: while the agent's turn is under way, only proof that it is gone ends the wait. */
async function agentStillInTerminal(
  runtime: OrcaRuntimeService,
  resource: WorkerTerminalResourceRow,
  handle: string
): Promise<boolean> {
  const { agents, workers } = runtime.parts
  const deadline = Date.now() + TURN_END_WAIT_MS
  for (;;) {
    // Read before presence, so a turn that ends in between is read once more.
    const inTurn = workers.isWorkerAgentInTurn(resource)
    const { running, inspected } = await confirmTerminalAgent(runtime, handle)
    if (running || !inTurn) {
      return running
    }
    const process = await agents.checkTerminalAgentPresence(handle, 0).catch(() => null)
    if (inspected?.idleShellProven || process === 'exited') {
      return false
    }
    if (Date.now() >= deadline) {
      throw unverifiable(resource.owner_dispatch_id, `its process is ${process ?? 'unverifiable'}`)
    }
    await new Promise((resolve) => setTimeout(resolve, TURN_END_POLL_MS))
  }
}

/** The agent exited and left Orca's shell behind: close it the way worker-release does before replacing it. */
async function releaseLeftoverShell(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  replacedFor: WorkerTerminalReplacement,
  release: LeftoverShellRelease
): Promise<void> {
  release.admit()
  const requested = db.terminalReleases.requestWorkerTerminalRelease(dispatchId, { replacedFor })
  if (requested.disposition === 'requested') {
    release.requested(dispatchId)
    await completeWorkerTerminalRelease({
      runtime,
      db,
      dispatchId,
      resource: requested.resource,
      keepBound: true
    })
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
