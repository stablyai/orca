import type { AgentSessionWorkspaceSleepResult } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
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
import {
  requestRemoteWorktreeSleep,
  type RemoteWorkspaceCall
} from './remote-workspace-terminal-sleep'
import type { LifecycleCommand } from '../lifecycle/workspace-lifecycle-command'
import { teardownStops } from '../removal/owned-session-teardown-policy'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'

export type WorkspaceSleepDeps = {
  /** The window follows: it hides the workspace's browsers and panes before any terminal stops. */
  notify: (notice: WorkspaceSleepNotice) => void
  sleepOwnTerminals: (worktreeId: string) => Promise<RuntimeWorktreeTerminalSleepResult>
  callEnvironment: (environmentId: string) => RemoteWorkspaceCall
  stopOwnChats: (
    worktreeId: string,
    markAsleep: boolean,
    admit?: WorkspaceChatStopAdmission
  ) => Promise<AgentSessionWorkspaceSleepResult>
  /** Settles once a wake of the workspace's VM that is under way has finished (whatever its
   *  outcome): a sleep stops what the woken server runs. */
  vmWakeSettled: (worktreeId: string) => Promise<void>
  /**
   * Suspends the VM once its turn comes, unless `wanted` no longer holds by then.
   * Resolves true only when the recipe actually suspended; false when skipped or no-op.
   */
  suspendVm: ((worktreeId: string, wanted: () => boolean) => Promise<boolean>) | null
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
  /** hostGone cannot bypass delete/close observation; refuse so batch peers are not stalled. */
  blocksHostGone: (target: WorkspaceSleepTarget) => boolean
}

const CHAT_STOP_TIMEOUT_MS = 120_000

// A paired server that answered: a refusal carries its code, the rest name what it observed.
const ANSWERED_ENVIRONMENT_FAILURES = new Set([
  'terminal_worktree_sleep_still_live',
  'terminal_worktree_sleep_invalid_response'
])

/** Legacy peers that still listed a live PTY after stop polls; that is not lost contact. */
const LEGACY_LIVE_TERMINAL_FAILURES = new Set(['terminal_worktree_sleep_legacy_still_live'])

/** Coded transport timeouts mean the paired host never answered, not a verified refusal. */
const ENVIRONMENT_LOST_CONTACT_CODES = new Set(['runtime_timeout'])

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function hasCode(error: unknown): boolean {
  return error instanceof Error && 'code' in error
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) {
    return undefined
  }
  const code = (error as Error & { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function executionHostOf(host: WorkspaceSleepHost): ExecutionHostId {
  return host.kind === 'self'
    ? LOCAL_EXECUTION_HOST_ID
    : toRuntimeExecutionHostId(host.environmentId)
}

function transportLostContact(error: unknown): boolean {
  if (!(error instanceof Error) || !('data' in error)) {
    return false
  }
  const data = (error as Error & { data?: unknown }).data
  return (
    typeof data === 'object' &&
    data !== null &&
    'lostContact' in data &&
    (data as { lostContact?: unknown }).lostContact === true
  )
}

/** Only lost contact is unconfirmed; an answer, even a refusal, is a plain failure. */
function terminalLostContact(host: WorkspaceSleepHost, error: unknown): boolean {
  const message = messageOf(error)
  if (LEGACY_LIVE_TERMINAL_FAILURES.has(message)) {
    return false
  }
  if (host.kind === 'self') {
    return message === 'terminal_liveness_unavailable'
  }
  if (transportLostContact(error)) {
    return true
  }
  const code = errorCode(error)
  if (code !== undefined && ENVIRONMENT_LOST_CONTACT_CODES.has(code)) {
    return true
  }
  return code === undefined && !ANSWERED_ENVIRONMENT_FAILURES.has(message)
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

type ChatStops = { receipts: WorkspaceChatStopReceipt[]; failed: boolean; lostContact: boolean }

/** Each host stops only the chats it runs, so every one is asked. Never rejects. */
async function stopChats(
  deps: WorkspaceSleepDeps,
  target: WorkspaceSleepTarget,
  markAsleep: boolean,
  admit?: WorkspaceChatStopAdmission
): Promise<ChatStops> {
  const stops: ChatStops = { receipts: [], failed: false, lostContact: false }
  await Promise.all(
    target.chatHosts.map(async (host) => {
      let result: unknown
      try {
        result =
          host.kind === 'self'
            ? await deps.stopOwnChats(target.worktreeId, markAsleep, admit)
            : await stopEnvironmentChats(
                deps.callEnvironment(host.environmentId),
                target.worktreeId,
                markAsleep
              )
      } catch (error) {
        console.error('[workspace-sleep] native chat stop failed', {
          worktreeId: target.worktreeId,
          error
        })
        stops.failed = true
        // A paired server that never answered leaves the chats unconfirmed.
        stops.lostContact ||= host.kind === 'environment' && !hasCode(error)
        return
      }
      if (!isChatStopResult(result)) {
        stops.failed = true
        return
      }
      stops.failed ||= (result.failures?.length ?? 0) > 0
      stops.receipts.push({
        executionHostId: executionHostOf(host),
        stoppedSessionIds: result.stoppedSessionIds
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
  /** Opt-in: lost-contact terminal stops still suspend the recipe VM (#71641). */
  hostGone = false
): Promise<WorkspaceSleepAttempt> {
  const { worktreeId } = target
  const move = projectMovePauseId ? { projectMovePauseId } : {}
  await deps.vmWakeSettled(worktreeId)
  deps.notify({ worktreeId, phase: 'started', ...move })
  let failure: string | undefined
  let vmSuspendFailure: string | undefined
  let unverifiable = false
  let stoppedPtyIds: string[] | null = null
  let chats: ChatStops = { receipts: [], failed: false, lostContact: false }
  // A refused chat stays awake, so the workspace is not asleep and the window keeps it open.
  let refused = false
  const gate: WorkspaceChatStopAdmission | undefined =
    admit && ((sessionId, work) => admit(sessionId, work) || ((refused = true), false))
  try {
    try {
      stoppedPtyIds = await sleepTerminals(deps, target)
    } catch (error) {
      failure = messageOf(error)
      unverifiable = terminalLostContact(target.terminalHost, error)
      stoppedPtyIds =
        error instanceof Error && 'stoppedPtyIds' in error && Array.isArray(error.stoppedPtyIds)
          ? error.stoppedPtyIds.filter((id): id is string => typeof id === 'string')
          : null
    }
    if (teardownStops('sleep', 'structured-chat')) {
      chats = await stopChats(deps, target, markAsleep, gate)
    }
  } finally {
    batch.chatsSettled()
  }
  // Lost contact alone keeps the workspace open unless the caller said the host is gone.
  const proceedDespiteUnverifiable = hostGone && unverifiable && failure !== undefined
  let hostGoneSuspended = false
  // A VM may carry another workspace's host: the whole batch's chats settle before any suspends.
  if ((!failure || proceedDespiteUnverifiable) && !refused && deps.suspendVm) {
    await batch.batchChatsSettled
    try {
      // Reopened mid-sleep, even while the suspend waits its turn: it is the user's again, so
      // its VM keeps running.
      const suspended = await deps.suspendVm(worktreeId, () => !reopened())
      hostGoneSuspended = proceedDespiteUnverifiable && suspended
    } catch (error) {
      console.error('[workspace-sleep] host suspension failed', { worktreeId, error })
      vmSuspendFailure = messageOf(error)
    }
  }
  // hostGone only settles after a real suspend; verified stops still sleep without a VM.
  const hostGoneSettled = proceedDespiteUnverifiable && hostGoneSuspended && !vmSuspendFailure
  const keptOpen = failure !== undefined && !hostGoneSettled
  const records = target.terminalHost.kind === 'self' ? deps.ownRecords(worktreeId) : null
  deps.notify({
    worktreeId,
    phase: 'ended',
    slept: !keptOpen && !refused,
    stoppedPtyIds,
    records,
    ...move
  })
  return {
    worktreeId,
    ...(keptOpen && failure ? { failure } : {}),
    ...(vmSuspendFailure ? { vmSuspendFailure } : {}),
    chatFailed: chats.failed,
    receipts: chats.receipts,
    unverifiable: unverifiable || chats.lostContact
  }
}
