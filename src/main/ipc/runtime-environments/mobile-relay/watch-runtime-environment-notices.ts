import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayHostWatch
} from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { ManagedRuntimeCallPreparation } from '../managed-orcad/runtime-environment-managed-tunnel'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { getRuntimeEnvironmentTransportGeneration } from '../connections/runtime-environment-transport-generation'
import { subscribeRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import { isRuntimeSubscriptionReplayResponse } from '../../../../shared/remote-runtime/rpc/runtime-subscription-replay'

const BACKGROUND_WATCH_PREPARATION: ManagedRuntimeCallPreparation = {
  wslStart: 'never',
  background: true
}

/** Main's own notifications stream from one server, bound to the transport and pairing it opened on. */
export async function watchRuntimeEnvironmentNotices(args: {
  userDataPath: string
  environmentId: string
  expected: { pairingRevision: number; runtimeId: string | null }
  preparation?: ManagedRuntimeCallPreparation
  findEnvironment: () => Promise<{ pairingRevision: number; runtimeId: string | null } | undefined>
  callbacks: Parameters<NonNullable<MobileDesktopRelayHosts['watchNotices']>>[2]
}): Promise<MobileDesktopRelayHostWatch> {
  const {
    userDataPath,
    environmentId,
    expected,
    preparation = BACKGROUND_WATCH_PREPARATION,
    findEnvironment,
    callbacks
  } = args
  const controller = new AbortController()
  let subscription: { close: () => void } | null = null
  const generation = getRuntimeEnvironmentTransportGeneration(environmentId)
  const current = (): boolean =>
    !controller.signal.aborted &&
    getRuntimeEnvironmentTransportGeneration(environmentId) === generation
  const close = (): void => {
    controller.abort()
    subscription?.close()
  }
  const end = (): void => {
    if (!controller.signal.aborted) {
      close()
      callbacks.onClose()
    }
  }
  const environment = await findEnvironment()
  if (
    !environment ||
    !current() ||
    isRuntimeEnvironmentManuallyDisconnected(environmentId) ||
    environment.pairingRevision !== expected.pairingRevision ||
    environment.runtimeId !== expected.runtimeId
  ) {
    queueMicrotask(end)
    return { close, current }
  }
  subscribeRuntimeEnvironment(
    userDataPath,
    environmentId,
    'notifications.subscribe',
    { includeDesktopSuppressed: true },
    15_000,
    {
      onEvent: (payload) => {
        if (
          payload.type === 'response' &&
          payload.response.ok &&
          !isRuntimeSubscriptionReplayResponse(payload.response) &&
          current()
        ) {
          callbacks.onEvent(payload.response.result)
        }
      },
      onClose: end
    },
    current,
    controller.signal,
    preparation
  ).then((opened) => {
    subscription = opened
    if (controller.signal.aborted) {
      opened.close()
    }
  }, end)
  return { close, current }
}
