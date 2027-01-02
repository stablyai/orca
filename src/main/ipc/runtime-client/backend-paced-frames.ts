import {
  BACKEND_PACED_FRAMES_NOTIFY_CHANNEL,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
} from '#shared/backend/backend-control-lane'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import {
  latestPacedFramesEntry,
  loadPacedFramesRollout
} from '../../runtime/rpc/mobile/e2ee/mobile-paced-frames-rollout'
import { onRolloutConfigReceived } from '../../updater/rollout/rollout-flags'

/** Only main polls the rollout block, so the backend, which serves phones, is told its entry. */
export function forwardPacedFramesToBackend(
  backend: Pick<
    BackendSupervisor,
    'callRuntimeControl' | 'getConnectionState' | 'onConnectionStateChanged'
  >
): () => void {
  let loaded = false
  const publish = (): void => {
    if (!loaded || !backend.getConnectionState().connected) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_PACED_FRAMES_NOTIFY_CHANNEL,
        senderId: 0,
        args: [latestPacedFramesEntry()]
      })
      .catch(() => {})
  }
  const stopFlags = onRolloutConfigReceived(publish)
  const stopConnection = backend.onConnectionStateChanged(publish)
  void loadPacedFramesRollout().then(() => {
    loaded = true
    publish()
  })
  return () => {
    stopFlags()
    stopConnection()
  }
}
