import { PIPELINE_EVENT_STREAM_METHODS } from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { PIPELINE_WEB_FIXTURE_METHODS } from '../../../../shared/rpc-contract/pipeline-v3-web-fixture-params'
import type { DeviceEntry } from './pairing/device-entry'
import type { DeviceRegistry } from './pairing/device-registry'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'

export function socketDeviceReader(
  registry: DeviceRegistry | null | undefined,
  socket: AuthenticatedMobileSocket | undefined,
  token: string | undefined
): () => DeviceEntry | null | undefined {
  return () =>
    socket
      ? registry?.resolveAuthenticatedPrincipal(socket.device)
      : token
        ? registry?.validateToken(token)
        : null
}

export function pipelineSocketAuthorization(
  method: string,
  resolveDevice: () => DeviceEntry | null | undefined,
  device: DeviceEntry
): (() => void) | undefined {
  if (
    method !== PIPELINE_EVENT_STREAM_METHODS.subscribe &&
    !Object.values(PIPELINE_WEB_FIXTURE_METHODS).some((fixtureMethod) => fixtureMethod === method)
  ) {
    return undefined
  }
  return () => {
    const current = resolveDevice()
    if (current?.deviceId !== device.deviceId || current.scope !== device.scope) {
      throw new Error('permission_denied')
    }
  }
}
