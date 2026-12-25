import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionProviderChild as Child } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionCloseObservation } from '../native-chat/agent-session-wire/termination/structured-agent-session-exit-observation'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import { recordWorkspaceProcessHandle } from '../runtime/orchestration/db/bot-groups/bot-group-workspace-stops'
import { isPidDead, isProcessGroupDead, readOsProcessIdentity } from './workspace-stop-os-probe'

export {
  isLocalNativeExecutionHost,
  parsePosixPsIdentity,
  readOsProcessIdentity,
  verifyPersistedProcessHandleDead,
  type OsProcessIdentity,
  type PersistedProcessHandleProbe
} from './workspace-stop-os-probe'

// Only the exact child captured before this mutation can complete it. Nothing
// supplied in a cancel reply can produce or transfer an observation.
type Capture = {
  session: string
  operation: string
  generation: string
  scope: string
  fence: number
  verified: boolean
}
const requests = new WeakMap<Child, Capture>()

/** Return the owner PID only when it belongs to a native local-host process (never remote SSH or WSL). */
export function localNativeOwnerPid(
  record:
    | {
        location?: Pick<AgentSessionRecord['location'], 'executionHostId' | 'wslDistro'> | null
        lease?: { ownerProcess?: { hostId?: string; pid?: number } | null } | null
      }
    | null
    | undefined
): number | undefined {
  const owner = record?.lease?.ownerProcess
  if (
    !owner ||
    typeof owner.pid !== 'number' ||
    !Number.isSafeInteger(owner.pid) ||
    owner.pid <= 0
  ) {
    return undefined
  }
  if (owner.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  if (
    record?.location &&
    (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      record.location.wslDistro !== null)
  ) {
    return undefined
  }
  return owner.pid
}

export async function persistStopProcessHandle(
  conn: OrchestrationDbConnection,
  sessionId: string,
  fence: number,
  generation: string,
  record: NonNullable<ReturnType<StructuredAgentSessionHost['deps']['store']['getRecord']>>,
  child: ReturnType<NonNullable<StructuredAgentSessionHost['reads']['workspaceStopChild']>>
) {
  const ownerPid = localNativeOwnerPid(record)
  const isLocalRecord =
    !record.location ||
    (record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
      record.location.wslDistro === null)
  const effectivePid =
    isLocalRecord && typeof child?.pid === 'number' && child.pid > 0 ? child.pid : ownerPid
  if (effectivePid === undefined) {
    return
  }
  const osInfo = await readOsProcessIdentity(effectivePid)
  recordWorkspaceProcessHandle(conn, {
    sessionId,
    fence,
    generation,
    pid: effectivePid,
    pgid: child?.pgid ?? osInfo?.pgid ?? effectivePid,
    startedAt: osInfo?.startedAt ?? '',
    command: osInfo?.command ?? ''
  })
}

export async function cancelSessionWithTimeout(
  host: StructuredAgentSessionHost,
  callerKey: string,
  sessionId: string,
  operation: string,
  fence: number,
  hasProof: boolean
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      (async () => {
        const reply = await host.cancel(
          { callerKey },
          {
            envelope: {
              sessionId,
              clientOperationId: operation,
              expectedRuntimeFence: fence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.cancel',
                sessionId,
                fields: {}
              })
            }
          }
        )
        if (reply.ok && hasProof) {
          await host.serialize(sessionId, async () => {})
        }
        return reply
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new BotFailureError('groupWorkspaceStopUnknown')), 10000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Actively probe OS process group and/or descendant PIDs so root-pipe EOF never masks a surviving descendant. */
export function verifyProcessTreeExited(opts: {
  pgid?: number
  pids?: readonly number[]
  platform?: NodeJS.Platform
}): boolean {
  const platform = opts.platform ?? process.platform
  const hasPgid = typeof opts.pgid === 'number' && Number.isSafeInteger(opts.pgid) && opts.pgid > 0
  const pids = opts.pids ?? []
  if (!hasPgid && pids.length === 0) {
    return false
  }
  if (platform === 'win32') {
    if (pids.length > 0) {
      return pids.every((pid) => isPidDead(pid))
    }
    return hasPgid ? isPidDead(opts.pgid!) : false
  }
  if (hasPgid && !isProcessGroupDead(opts.pgid!, platform)) {
    return false
  }
  return pids.every((pid) => isPidDead(pid))
}

/** Fail-closed process-tree close verifier shared by observeWorkspaceExit and async child exit persistence. */
export function isVerifiedCloseProcessTree(
  close: StructuredAgentSessionCloseObservation | undefined,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (
    !close ||
    close.deathEvidenceKind ||
    close.processExit?.root !== 'exited' ||
    close.processExit.workload !== 'exited' ||
    close.inheritedPipeOnly === true
  ) {
    return false
  }
  if (close.pgid === undefined && (!close.descendantPids || close.descendantPids.length === 0)) {
    return false
  }
  return verifyProcessTreeExited({
    pgid: close.pgid,
    pids: close.descendantPids,
    platform
  })
}

export function captureWorkspaceExit(
  child: Child | null | undefined,
  session: string,
  operation: string,
  fence: number,
  scope: string
) {
  if (
    !child?.generation ||
    !scope ||
    child.fence !== fence ||
    child.outcomeLost ||
    child.phase === 'starting' ||
    child.exitObservation?.().close ||
    requests.has(child)
  ) {
    return
  }
  const capture: Capture = {
    session,
    operation,
    generation: child.generation,
    scope,
    fence,
    verified: false
  }
  requests.set(child, capture)
  return {
    generation: capture.generation,
    verified: () =>
      requests.get(child) === capture &&
      capture.verified &&
      !child.outcomeLost &&
      child.generation === capture.generation &&
      child.fence === fence,
    release: () => {
      if (requests.get(child) === capture) {
        requests.delete(child)
      }
    }
  }
}

export function observeWorkspaceExit(child: Child, session: string, operation: string) {
  const request = requests.get(child)
  if (
    !request ||
    request.operation !== operation ||
    request.session !== session ||
    request.generation !== child.generation ||
    request.fence !== child.fence ||
    child.outcomeLost
  ) {
    return
  }
  const close = child.exitObservation?.().close
  request.verified = !child.close?.stopOutcome?.errors.length && isVerifiedCloseProcessTree(close)
}
