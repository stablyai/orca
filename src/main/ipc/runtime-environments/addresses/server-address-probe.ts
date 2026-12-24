import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import type { RuntimeHostStatusResponse } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type ServerStatusAnswer = Extract<RuntimeHostStatusResponse, { ok: true }>

const PROBE_TIMEOUT_MS = 10_000

/** Proves this exact address reaches the paired server, by its host key and this computer's access. */
export async function probeServerAddress(
  connection: PairedRuntimeConnection,
  endpoint: string,
  signal?: AbortSignal
): Promise<ServerStatusAnswer> {
  const response = await sendRemoteRuntimeRequestOnOwnSocket<RuntimeStatus>(
    { ...connection, endpoint, dialsOwnEndpoint: true },
    'status.get',
    undefined,
    PROBE_TIMEOUT_MS,
    undefined,
    undefined,
    signal,
    ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  )
  if (!response.ok) {
    throw new RemoteRuntimeClientError(response.error.code, response.error.message)
  }
  return response
}
