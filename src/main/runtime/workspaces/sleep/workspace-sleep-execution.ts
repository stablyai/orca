import type {
  AgentSessionMovePauseRefusal,
  AgentSessionWorkspaceSleepResult
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { toRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeWorktreeTerminalSleepResult } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  WorkspaceChatStopReceipt,
  WorkspaceSleepHost,
  WorkspaceSleepNotice,
  WorkspaceSleepOutcome,
  WorkspaceSleepTarget
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  remoteStopContact,
  requestRemoteWorktreeSleep,
  type RemoteWorkspaceCall
} from './remote-workspace-terminal-sleep'
import type { LifecycleCommand } from '../lifecycle/workspace-lifecycle-command'
import { teardownStops } from '../removal/owned-session-teardown-policy'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'

export type WorkspaceSleepDeps = {
  noteRequested: (worktreeId: string) => void
  readVm: (worktreeId: string) => { id: string; runtimeEnvironmentId?: string } | undefined
  /** The window follows: it hides the workspace's browsers and panes before any terminal stops. */
  notify: (notice: WorkspaceSleepNotice) => void
  sleepOwnTerminals: (worktreeId: string) => Promise<RuntimeWorktreeTerminalSleepResult>
  callEnvironment: (environmentId: string) => RemoteWorkspaceCall
  stopOwnChats: (
    worktreeId: string,
    markAsleep: boolean,
    admit?: WorkspaceChatStopAdmission,
    projectMove?: boolean
  ) => Promise<AgentSessionWorkspaceSleepResult>
  /** Settles once a wake of the workspace's VM that is under way has finished (whatever its
   *  outcome): a sleep stops what the woken server runs. */
  vmWakeSettled: (worktreeId: string) => Promise<void>
  /** Suspends the VM once its turn comes, unless `wanted` no longer holds by then. */
  suspendVm:
    | ((worktreeId: string, wanted: () => boolean, assertOwner?: () => void) => Promise<void>)
    | null
  /** The wake records main keeps for this host's workspace, read after its terminals stopped. */
  ownRecords: (worktreeId: string) => SleepingAgentSessionRecord[]
  /** Starts watching for the workspace being reopened; the returned check says whether it was. */
  watchReopen: (worktreeId: string) => () => boolean
}

/** The outcome plus whether the host never confirmed it, which pauses the workspace's queue. */
export type WorkspaceSleepAttempt = WorkspaceSleepOutcome & { unverifiable: boolean }

/** How a batch puts each workspace's sleep in its queue. */
export type WorkspaceSleepQueue = {
  submit: (
    target: WorkspaceSleepTarget,
    command: LifecycleCommand<WorkspaceSleepAttempt>
  ) => Promise<WorkspaceSleepAttempt>
  /** Waits behind a pause: it will not stop its chats while this batch waits to suspend VMs. */
  paused: (target: WorkspaceSleepTarget) => boolean
}

const CHAT_STOP_TIMEOUT_MS = 120_000

// A paired server that answered: a refusal carries its code, the rest name what it observed.
const ANSWERED_ENVIRONMENT_FAILURES = new Set([
  'terminal_worktree_sleep_still_live',
  'terminal_worktree_sleep_invalid_response',
  'terminal_worktree_sleep_unverified',
  'terminal_liveness_unavailable'
])

function executionHostOf(host: WorkspaceSleepHost): ExecutionHostId {
  return host.kind === 'self'
    ? LOCAL_EXECUTION_HOST_ID
    : toRuntimeExecutionHostId(host.environmentId)
}

/** Local admission failures and remote refusals both block suspension. */
function terminalContact(host: WorkspaceSleepHost, error: unknown) {
  if (host.kind === 'self') {
    return errorMessage(error) === 'terminal_liveness_unavailable' ? 'lost' : 'blocked'
  }
  return ANSWERED_ENVIRONMENT_FAILURES.has(errorMessage(error))
    ? 'blocked'
    : remoteStopContact(error)
}

/** The terminal PTY ids the window binds, proven stopped; throws when the host cannot prove it. */
async function sleepTerminals(deps: WorkspaceSleepDeps, target: WorkspaceSleepTarget) {
  const host = target.terminalHost
  if (host.kind === 'environment') {
    const handles = await requestRemoteWorktreeSleep(
      deps.callEnvironment(host.environmentId),
      target.worktreeId
    )
    return handles.map((handle) => toRemoteRuntimePtyId(handle, host.environmentId))
  }
  const result = await deps.sleepOwnTerminals(target.worktreeId)
  if (result.postStopVerified !== true) {
    throw Object.assign(new Error(result.postStopFailure), { stoppedPtyIds: result.stoppedPtyIds })
  }
  return result.stoppedPtyIds
}

/** A paired server's chat stop. An older server refuses the Sleep mark, so it is asked without. */
async function stopEnvironmentChats(
  call: RemoteWorkspaceCall,
  workspaceId: string,
  markAsleep: boolean
): Promise<unknown> {
  if (markAsleep) {
    try {
      return await call(
        'agentSession.sleepWorkspace',
        { workspaceId, markAsleep: true },
        CHAT_STOP_TIMEOUT_MS
      )
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'invalid_argument')) {
        throw error
      }
    }
  }
  return call('agentSession.sleepWorkspace', { workspaceId }, CHAT_STOP_TIMEOUT_MS)
}

function isChatStopResult(value: unknown): value is AgentSessionWorkspaceSleepResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'stoppedSessionIds' in value &&
    Array.isArray(value.stoppedSessionIds)
  )
}

// Validate the envelope separately from the outcome. A failed batch may also confirm stops.
function validRecoveryReceipt(result: AgentSessionWorkspaceSleepResult): boolean {
  return (
    result.stoppedSessionIds.every((id) => typeof id === 'string' && id.length > 0) &&
    (result.unprovenSessionIds === undefined ||
      (Array.isArray(result.unprovenSessionIds) && result.unprovenSessionIds.length === 0)) &&
    (result.failures === undefined ||
      (Array.isArray(result.failures) &&
        result.failures.every((failure) => typeof failure === 'object' && failure !== null)))
  )
}

type ChatStops = {
  receipts: WorkspaceChatStopReceipt[]
  failed: boolean
  lostContact: boolean
  unconfirmed: boolean
  moveRefusals: AgentSessionMovePauseRefusal[]
}

const noChatStops = (): ChatStops => ({
  receipts: [],
  failed: false,
  lostContact: false,
  unconfirmed: false,
  moveRefusals: []
})

/** Each host stops only the chats it runs, so every one is asked. Never rejects. */
async function stopChats(
  deps: WorkspaceSleepDeps,
  target: WorkspaceSleepTarget,
  markAsleep: boolean,
  admit: WorkspaceChatStopAdmission | undefined,
  projectMove: boolean,
  recovering: boolean,
  terminalSilent: boolean
): Promise<ChatStops> {
  const stops = noChatStops()
  await Promise.all(
    target.chatHosts.map(async (host) => {
      let result: unknown
      try {
        result =
          host.kind === 'self'
            ? await deps.stopOwnChats(target.worktreeId, markAsleep, admit, projectMove)
            : await stopEnvironmentChats(
                deps.callEnvironment(host.environmentId),
                target.worktreeId,
                markAsleep
              )
      } catch (error) {
        const contact = host.kind === 'environment' ? remoteStopContact(error) : 'blocked'
        if (
          terminalSilent &&
          host.kind === 'environment' &&
          contact === 'lost' &&
          target.terminalHost.kind === 'environment' &&
          host.environmentId === target.terminalHost.environmentId
        ) {
          stops.unconfirmed = true
          return
        }
        console.error('[workspace-sleep] native chat stop failed', {
          worktreeId: target.worktreeId,
          error
        })
        stops.failed = true
        // A paired server that never answered leaves the chats unconfirmed.
        stops.lostContact ||= contact !== 'blocked'
        return
      }
      if (!isChatStopResult(result) || (recovering && !validRecoveryReceipt(result))) {
        stops.failed = true
        return
      }
      stops.failed ||= (result.failures?.length ?? 0) > 0
      stops.moveRefusals.push(
        ...(result.failures ?? []).flatMap(({ moveRefusal }) => moveRefusal ?? [])
      )
      stops.receipts.push({
        executionHostId: executionHostOf(host),
        stoppedSessionIds: result.stoppedSessionIds,
        ...(result.unprovenSessionIds ? { unprovenSessionIds: result.unprovenSessionIds } : {})
      })
    })
  )
  return stops
}

/** Hide panes/browsers, stop host-owned terminals and chats, then await all batch chats before suspending VMs; reopening keeps the VM alive. */
export async function sleepWorkspace(
  deps: WorkspaceSleepDeps,
  target: WorkspaceSleepTarget,
  markAsleep: boolean,
  batch: { chatsSettled: () => void; batchChatsSettled: Promise<unknown> },
  reopened: () => boolean,
  projectMovePauseId?: string,
  admit?: WorkspaceChatStopAdmission,
  assertOwner?: () => void
): Promise<WorkspaceSleepAttempt> {
  const hostGone = assertOwner !== undefined
  const { worktreeId } = target
  const move = projectMovePauseId ? { projectMovePauseId } : {}
  await deps.vmWakeSettled(worktreeId)
  // SSH wake may re-pair the same VM with a different runtime environment.
  assertOwner?.()
  deps.notify({ worktreeId, phase: 'started', ...move })
  let failure: string | undefined
  let vmSuspendFailure: string | undefined
  let unverifiable = false
  let unconfirmedTerminals = false
  let stoppedPtyIds: string[] | null = null
  let chats = noChatStops()
  // A refused chat stays awake, so the workspace is not asleep and the window keeps it open.
  let refused = false
  const gate: WorkspaceChatStopAdmission | undefined =
    admit && ((sessionId, work) => admit(sessionId, work) || ((refused = true), false))
  try {
    try {
      stoppedPtyIds = await sleepTerminals(deps, target)
    } catch (error) {
      const terminalFailure = errorMessage(error)
      const contact = terminalContact(target.terminalHost, error)
      stoppedPtyIds =
        error instanceof Error && 'stoppedPtyIds' in error && Array.isArray(error.stoppedPtyIds)
          ? error.stoppedPtyIds.filter((id): id is string => typeof id === 'string')
          : null
      // A local stop receipt proves the service answered, even when its final liveness probe failed.
      if (hostGone && contact === 'lost' && stoppedPtyIds === null) {
        unconfirmedTerminals = true
      } else {
        failure = terminalFailure
        // An answered but unverified stop still needs a fresh owner observation.
        // Seeing a live legacy PTY blocks VM recovery, not the queue hold.
        unverifiable =
          contact !== 'blocked' ||
          (target.terminalHost.kind === 'environment' &&
            error instanceof Error &&
            !('code' in error) &&
            (terminalFailure === 'terminal_worktree_sleep_legacy_unverified' ||
              terminalFailure === 'terminal_worktree_sleep_unverified' ||
              terminalFailure === 'terminal_liveness_unavailable'))
      }
    }
    if (teardownStops('sleep', 'structured-chat')) {
      chats = await stopChats(
        deps,
        target,
        markAsleep,
        gate,
        projectMovePauseId !== undefined,
        hostGone,
        unconfirmedTerminals
      )
    }
  } finally {
    batch.chatsSettled()
  }
  // A VM may carry another workspace's host: the whole batch's chats settle before any suspends.
  const canSleep = failure === undefined && !refused && !(hostGone && chats.failed)
  if (canSleep && deps.suspendVm) {
    await batch.batchChatsSettled
    try {
      // Reopened mid-sleep, even while the suspend waits its turn: it is the user's again, so
      // its VM keeps running.
      await deps.suspendVm(worktreeId, () => !reopened(), assertOwner)
    } catch (error) {
      console.error('[workspace-sleep] host suspension failed', { worktreeId, error })
      vmSuspendFailure = errorMessage(error)
    }
  }
  if (hostGone && reopened()) {
    failure ??= 'workspace_reopened'
  }
  const slept = canSleep && !(hostGone && (vmSuspendFailure !== undefined || failure !== undefined))
  const records = target.terminalHost.kind === 'self' ? deps.ownRecords(worktreeId) : null
  deps.notify({
    worktreeId,
    phase: 'ended',
    slept,
    stoppedPtyIds,
    records,
    ...move
  })
  return {
    worktreeId,
    ...(failure !== undefined ? { failure } : {}),
    ...(vmSuspendFailure !== undefined ? { vmSuspendFailure } : {}),
    chatFailed: chats.failed,
    ...(chats.moveRefusals.length > 0 ? { chatMoveRefusals: chats.moveRefusals } : {}),
    receipts: chats.receipts,
    unverifiable:
      unverifiable ||
      chats.lostContact ||
      ((unconfirmedTerminals || chats.unconfirmed) && !(slept && deps.suspendVm !== null))
  }
}
