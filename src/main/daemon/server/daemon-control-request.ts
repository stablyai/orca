import { readTerminalStartFailure } from '../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type { Socket } from 'node:net'
import { NOTIFY_PREFIX, type DaemonRequest } from '../protocol/daemon-rpc-contract'
import { encodeNdjson } from '../../../shared/json-stream/main-process-ndjson-framer'
import { readDaemonConnectionErrorCode } from '../protocol/daemon-connection-error'
import { readProviderRelayErrorCode } from '../protocol/provider-relay-error'
import { errorMessage } from '../../../shared/errors/error-message'

export async function answerDaemonControlRequest(
  socket: Socket,
  request: DaemonRequest,
  route: () => Promise<unknown>,
  onReply: () => void
): Promise<void> {
  const isNotify = request.id.startsWith(NOTIFY_PREFIX)
  try {
    const result = await route()
    if (!isNotify) {
      socket.write(encodeNdjson({ id: request.id, ok: true, payload: result }), onReply)
    }
  } catch (error) {
    if (!isNotify) {
      socket.write(
        encodeNdjson({
          id: request.id,
          ok: false,
          error: errorMessage(error),
          relayErrorCode: readProviderRelayErrorCode(error),
          connectionErrorCode: readDaemonConnectionErrorCode(error),
          ...(readTerminalStartFailure(error)
            ? { terminalStartFailure: readTerminalStartFailure(error) }
            : {})
        })
      )
    }
  }
}
