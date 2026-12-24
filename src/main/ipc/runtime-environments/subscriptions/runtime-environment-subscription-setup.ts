import { randomUUID } from 'node:crypto'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RemoteRuntimeTransportSubscription } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'

export type RuntimeEnvironmentSubscribeArgs = {
  selector: string
  method: string
  params?: unknown
  timeoutMs?: number
  subscriptionId?: string
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string | null
  /** An abortable call that is a poll: no use of an idle host, never a wake (#46567). */
  background?: boolean
  /** The user asked for it: it may wake a WSL host Orca stopped idle. */
  wake?: boolean
  /** An abortable call that is an explicit act; a feed or stream never sets it. */
  personAsked?: boolean
}

export function assertUniqueSubscriptionId(
  subscriptionId: string,
  remoteRuntimeSubscriptions: ReadonlyMap<string, unknown>,
  pendingSubscriptions: ReadonlyMap<string, unknown>
): void {
  if (remoteRuntimeSubscriptions.has(subscriptionId) || pendingSubscriptions.has(subscriptionId)) {
    throw new Error('Runtime environment subscription id already exists')
  }
}

export async function resolveSubscriptionEnvironment(
  userDataPath: string,
  args: RuntimeEnvironmentSubscribeArgs
) {
  const environment = await resolveEnvironment(userDataPath, args.selector)
  if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
    throw new Error('runtime_manually_disconnected')
  }
  const pairingRevision = environment.pairingRevision ?? environment.createdAt
  if (
    args.expectedEnvironmentPairingRevision !== undefined &&
    pairingRevision !== args.expectedEnvironmentPairingRevision
  ) {
    throw new Error('Runtime environment pairing changed; refresh and try again')
  }
  if (
    args.expectedEnvironmentRuntimeId !== undefined &&
    environment.runtimeId !== args.expectedEnvironmentRuntimeId
  ) {
    throw new Error('Runtime environment identity changed; refresh and try again')
  }
  return { environment, pairingRevision }
}

export type RetainedRemoteRuntimeSubscription = RemoteRuntimeTransportSubscription & {
  setupController: AbortController
  environmentId: string
  method: string
  ownSocket?: true
  ownerWebContentsId: number
  disposeRendererLifetime: () => void
  notifyClosed: () => void
}
export type PendingRuntimeSubscription = {
  ownerWebContentsId: number
  environmentId: string
  method: string
  /** An old server needs a socket for this stream, which others get over the control connection. */
  ownSocket?: true
  close: () => void
  notifyClosed: () => void
}

export async function assertSubscriptionPairingCurrent(
  getUserDataPath: () => string,
  environment: Awaited<ReturnType<typeof resolveEnvironment>>,
  pairingRevision: number,
  transportIsCurrent: () => boolean,
  disposeRendererLifetime: () => void,
  subscription: RemoteRuntimeTransportSubscription
): Promise<void> {
  let pairingIsCurrent = false
  try {
    const currentEnvironment = await resolveEnvironment(getUserDataPath(), environment.id)
    pairingIsCurrent =
      (currentEnvironment.pairingRevision ?? currentEnvironment.createdAt) === pairingRevision
  } catch {
    pairingIsCurrent = false
  }
  if (!transportIsCurrent() || !pairingIsCurrent) {
    disposeRendererLifetime()
    subscription.close()
    throw new Error('Runtime environment pairing changed; refresh and try again')
  }
}

export type RuntimeEnvironmentSubscriptionHandlerDependencies = {
  getUserDataPath: () => string
  remoteRuntimeSubscriptions: Map<string, RetainedRemoteRuntimeSubscription>
  pendingSubscriptions: Map<string, PendingRuntimeSubscription>
  createAssociationObserver?: (
    environmentId: string,
    identity: string
  ) => { observe: (frame: unknown) => void; dispose: () => void }
  recordLayoutFrame: (
    environmentId: string,
    method: string,
    response: RuntimeRpcResponse<unknown>
  ) => void
}

export function runtimeEnvironmentSubscriptionId(args: RuntimeEnvironmentSubscribeArgs): string {
  return typeof args.subscriptionId === 'string' && args.subscriptionId.length > 0
    ? args.subscriptionId
    : randomUUID()
}
