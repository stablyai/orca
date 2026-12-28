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
import {
  AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { isPlainRecord } from '#shared/validation/plain-record'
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
  requestRemoteWorktreeSleep,
  type RemoteWorkspaceCall
} from './remote-workspace-terminal-sleep'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../catalog/workspace-selector-candidates'
import type { LifecycleCommand } from '../lifecycle/workspace-lifecycle-command'
import { teardownStops } from '../removal/owned-session-teardown-policy'
import type { WorkspaceChatStopAdmission } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-workspace-sleep'

export type WorkspaceSleepDeps = {
  /** The window follows: it hides the workspace's browsers and panes before any terminal stops. */
  notify: (notice: WorkspaceSleepNotice) => void
  sleepOwnTerminals: (
    worktreeId: string,
    hostId?: ExecutionHostId,
    instanceId?: string
  ) => Promise<RuntimeWorktreeTerminalSleepResult>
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
  suspendVm: ((worktreeId: string, wanted: () => boolean) => Promise<void>) | null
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
const HOST_STATUS_TIMEOUT_MS = 15_000

// A paired server that answered: a refusal carries its code, the rest name what it observed.
const ANSWERED_ENVIRONMENT_FAILURES = new Set([
  'terminal_worktree_sleep_still_live',
  'terminal_worktree_sleep_invalid_response'
])

function hasCode(error: unknown): boolean {
  return error instanceof Error && 'code' in error
}

function executionHostOf(host: WorkspaceSleepHost): ExecutionHostId {
  return host.kind === 'self'
    ? (host.hostId ?? LOCAL_EXECUTION_HOST_ID)
    : toRuntimeExecutionHostId(host.environmentId)
}

/** Only lost contact is unconfirmed; an answer, even a refusal, is a plain failure. */
function terminalLostContact(host: WorkspaceSleepHost, error: unknown): boolean {
  if (host.kind === 'self') {
    return errorMessage(error) === 'terminal_liveness_unavailable'
  }
  return !hasCode(error) && !ANSWERED_ENVIRONMENT_FAILURES.has(errorMessage(error))
}

/** The terminal PTY ids the window binds, proven stopped; throws when the host cannot prove it. */
async function sleepTerminals(
  deps: WorkspaceSleepDeps,
  worktreeId: string,
  host: WorkspaceSleepHost
): Promise<string[]> {
  if (host.kind === 'environment') {
    const handles = await requestRemoteWorktreeSleep(
      deps.callEnvironment(host.environmentId),
      worktreeId,
      host.instanceId
    )
    return handles.map((handle) => toRemoteRuntimePtyId(handle, host.environmentId))
  }
  const result = await deps.sleepOwnTerminals(worktreeId, host.hostId, host.instanceId)
  if (result.postStopVerified !== true) {
    throw Object.assign(new Error(result.postStopFailure), { stoppedPtyIds: result.stoppedPtyIds })
  }
  return result.stoppedPtyIds
}

/** Each host stops its copy on its own; returns those that may still run it. Never rejects. */
async function sleepCopies(
  deps: WorkspaceSleepDeps,
  worktreeId: string,
  hosts: readonly WorkspaceSleepHost[]
): Promise<WorkspaceSleepHost[]> {
  const unstopped = await Promise.all(
    hosts.map(async (host) => {
      try {
        await sleepTerminals(deps, worktreeId, host)
        return []
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : errorMessage(error)
        if (code === WORKSPACE_SELECTOR_NOT_FOUND) {
          return []
        }
        console.error('[workspace-sleep] copy not stopped', { worktreeId, host, error })
        return [host]
      }
    })
  )
  return unstopped.flat()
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

/** True for v1.4.151 to v1.4.192: older hosts let a stopped terminal start again, newer ones run chats. */
function sleepsWithoutChats(status: unknown): boolean {
  return (
    isPlainRecord(status) &&
    Array.isArray(status.capabilities) &&
    status.capabilities.includes(AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY) &&
    !status.capabilities.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
  )
}

/** COMPAT(host-without-chat-sleep): a host that never runs chats has none to stop; remove once hosts before v1.4.231 are refused. */
async function stopEnvironmentChatsIfAny(
  call: RemoteWorkspaceCall,
  workspaceId: string,
  markAsleep: boolean
): Promise<unknown> {
  try {
    return await stopEnvironmentChats(call, workspaceId, markAsleep)
  } catch (error) {
    if (
      hasRuntimeRpcErrorCode(error, 'method_not_found') &&
      sleepsWithoutChats(await call('status.get', undefined, HOST_STATUS_TIMEOUT_MS))
    ) {
      return { stoppedSessionIds: [] }
    }
    throw error
  }
}

function isChatStopResult(value: unknown): value is AgentSessionWorkspaceSleepResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'stoppedSessionIds' in value &&
    Array.isArray(value.stoppedSessionIds)
  )
}

type ChatStops = {
  receipts: WorkspaceChatStopReceipt[]
  failed: boolean
  lostContact: boolean
  moveRefusals: AgentSessionMovePauseRefusal[]
}

const noChatStops = (): ChatStops => ({
  receipts: [],
  failed: false,
  lostContact: false,
  moveRefusals: []
})

/** Each host stops only the chats it runs, so every one is asked. Never rejects. */
async function stopChats(
  deps: WorkspaceSleepDeps,
  target: WorkspaceSleepTarget,
  markAsleep: boolean,
  admit: WorkspaceChatStopAdmission | undefined,
  projectMove: boolean
): Promise<ChatStops> {
  const stops = noChatStops()
  await Promise.all(
    target.chatHosts.map(async (host) => {
      let result: unknown
      try {
        result =
          host.kind === 'self'
            ? await deps.stopOwnChats(target.worktreeId, markAsleep, admit, projectMove)
            : await stopEnvironmentChatsIfAny(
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
  admit?: WorkspaceChatStopAdmission
): Promise<WorkspaceSleepAttempt> {
  const { worktreeId, terminalHost, twinTerminalHosts = [] } = target
  const move = projectMovePauseId ? { projectMovePauseId } : {}
  await deps.vmWakeSettled(worktreeId)
  deps.notify({ worktreeId, phase: 'started', ...move })
  let failure: string | undefined
  let vmSuspendFailure: string | undefined
  let unverifiable = false
  let stoppedPtyIds: string[] | null = null
  let unstopped: Promise<WorkspaceSleepHost[]> | null = null
  let chats = noChatStops()
  // A refused chat stays awake, so the workspace is not asleep and the window keeps it open.
  let refused = false
  const gate: WorkspaceChatStopAdmission | undefined =
    admit && ((sessionId, work) => admit(sessionId, work) || ((refused = true), false))
  try {
    try {
      stoppedPtyIds = await sleepTerminals(deps, worktreeId, terminalHost)
      // Now or never: after the chats, a shell the user opened there meanwhile would die.
      if (!reopened()) {
        unstopped = sleepCopies(deps, worktreeId, twinTerminalHosts)
      }
    } catch (error) {
      failure = errorMessage(error)
      unverifiable = terminalLostContact(terminalHost, error)
      stoppedPtyIds =
        error instanceof Error && 'stoppedPtyIds' in error && Array.isArray(error.stoppedPtyIds)
          ? error.stoppedPtyIds.filter((id): id is string => typeof id === 'string')
          : null
    }
    if (teardownStops('sleep', 'structured-chat')) {
      chats = await stopChats(deps, target, markAsleep, gate, projectMovePauseId !== undefined)
    }
  } finally {
    batch.chatsSettled()
  }
  // Before 'ended', while the window still holds the panes: a reopened one restarts after the stop.
  const unstoppedHosts = (await unstopped) ?? []
  // A VM may carry another workspace's host: the whole batch's chats settle before any suspends.
  if (!failure && !refused && deps.suspendVm) {
    await batch.batchChatsSettled
    try {
      // Reopened mid-sleep, even while the suspend waits its turn: it is the user's again, so
      // its VM keeps running.
      await deps.suspendVm(worktreeId, () => !reopened())
    } catch (error) {
      console.error('[workspace-sleep] host suspension failed', { worktreeId, error })
      vmSuspendFailure = errorMessage(error)
    }
  }
  let records: ReturnType<WorkspaceSleepDeps['ownRecords']> | null = null
  try {
    if ([terminalHost, ...twinTerminalHosts].some(({ kind }) => kind === 'self')) {
      records = deps.ownRecords(worktreeId)
    }
  } catch (error) {
    // The window holds every pane of the workspace closed until 'ended' arrives.
    console.error('[workspace-sleep] wake records unreadable', { worktreeId, error })
  }
  deps.notify({
    worktreeId,
    phase: 'ended',
    slept: !failure && !refused,
    stoppedPtyIds,
    records,
    ...move
  })
  return {
    worktreeId,
    ...(failure ? { failure } : {}),
    ...(unstoppedHosts.length > 0 ? { unstoppedHosts } : {}),
    ...(vmSuspendFailure ? { vmSuspendFailure } : {}),
    chatFailed: chats.failed,
    ...(chats.moveRefusals.length > 0 ? { chatMoveRefusals: chats.moveRefusals } : {}),
    receipts: chats.receipts,
    unverifiable: unverifiable || chats.lostContact
  }
}
