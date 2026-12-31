import { callAbortableRuntimeEnvironment } from './abortable-runtime-environment-call'
import { observePairingRefusal } from '../environment-revisions/runtime-environment-pairing-refresh'

export function callRuntimeEnvironmentWithRevision(
  args: Parameters<typeof callRuntimeEnvironmentOnce>[0]
): Promise<unknown> {
  return observePairingRefusal(callRuntimeEnvironmentOnce(args))
}

async function callRuntimeEnvironmentOnce(args: {
  environmentId: string
  method: string
  params: unknown
  timeoutMs?: number
  responseTimeoutMs?: number
  chatImage?: boolean
  signal?: AbortSignal
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
  /** A poll, not the user: no use of an idle WSL host, never a wake of one Orca stopped idle. */
  background?: boolean
  /** The user asked for it: it may wake a WSL host Orca stopped idle. */
  wake?: boolean
  /** An explicit act, not an inferred gesture: it may reconnect a host whose server is down. */
  personAsked?: boolean
  directSendQueuedAt?: number
  /** An orchestration write's retry key. Not with `signal`: the abortable path carries none. */
  orchestrationRequestId?: string
}): Promise<unknown> {
  if (args.signal) {
    return callAbortableRuntimeEnvironment(
      args.environmentId,
      args.method,
      args.params,
      args.timeoutMs,
      args.signal,
      args.expectedEnvironmentPairingRevision,
      args.expectedEnvironmentRuntimeId,
      args.background,
      args.wake,
      args.responseTimeoutMs,
      args.personAsked
    )
  }
  return window.api.runtimeEnvironments.call({
    selector: args.environmentId,
    method: args.method,
    params: args.params,
    timeoutMs: args.timeoutMs,
    ...(args.responseTimeoutMs !== undefined ? { responseTimeoutMs: args.responseTimeoutMs } : {}),
    ...(args.chatImage ? { chatImage: true } : {}),
    expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId: args.expectedEnvironmentRuntimeId,
    ...(args.background ? { background: true } : {}),
    ...(args.wake ? { wake: true } : {}),
    ...(args.personAsked ? { personAsked: true } : {}),
    ...(args.directSendQueuedAt !== undefined
      ? { directSendQueuedAt: args.directSendQueuedAt }
      : {}),
    ...(args.orchestrationRequestId ? { orchestrationRequestId: args.orchestrationRequestId } : {})
  })
}
