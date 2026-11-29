import type { RemoteServerUpdaterSnapshot } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { RemoteServerUpdateStageTransport } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-stages'
import { RemoteServerUpdaterStatusError } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-updater-polling'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  updaterCheck,
  updaterDownload,
  updaterInstall,
  updaterStatusRead
} from './host-orca-update-operations'

export const STATUS_READ_TIMEOUT_MS = 15_000
// The restart wait reads status and then asks why the old process failed; one read serves both.
const SAME_TICK_MS = 250

export function connectedClient(connections: RpcClientContextValue, hostId: string): RpcClient {
  const client = connections.getAllClients().find((entry) => entry.hostId === hostId)?.client
  if (!client) {
    throw new Error('host_not_connected')
  }
  return client
}

export async function readSnapshot(
  client: RpcClient,
  timeoutMs: number
): Promise<RemoteServerUpdaterSnapshot> {
  // A restart drops the socket; the read waits for the reconnect inside its own budget.
  const reply = await updaterStatusRead.request(client, undefined, {
    timeoutMs,
    budgetSpansConnect: true
  })
  return updaterStatusRead.interpret(reply)
}

/** The update stages' calls, through whichever client the computer has now. `alive` turns false
 *  once the computer is removed, which ends the stage at its next tick. */
export function stageTransport(
  connections: RpcClientContextValue,
  hostId: string,
  alive: () => boolean
): RemoteServerUpdateStageTransport {
  const client = () => connectedClient(connections, hostId)
  let last: { snapshot: RemoteServerUpdaterSnapshot; at: number } | null = null
  return {
    getRuntimeStatus: async (_id, timeoutMs, options) => {
      const live = client()
      // The restart wait asks for the new process now, not after the reconnect backoff.
      if (options?.force && live.getState() !== 'connected') {
        live.notifyForeground('focus')
      }
      const snapshot = await readSnapshot(live, timeoutMs ?? STATUS_READ_TIMEOUT_MS)
      last = { snapshot, at: Date.now() }
      return { runtimeId: snapshot.runtimeId, appVersion: snapshot.appVersion }
    },
    getUpdaterStatus: (_id, timeoutMs) =>
      last && Date.now() - last.at < SAME_TICK_MS
        ? Promise.resolve(last.snapshot)
        : readSnapshot(client(), timeoutMs ?? STATUS_READ_TIMEOUT_MS),
    check: async (_id, options) =>
      updaterCheck.interpret(await updaterCheck.request(client(), options)),
    download: async () => updaterDownload.interpret(await updaterDownload.request(client())),
    install: async () => updaterInstall.interpret(await updaterInstall.request(client())),
    // A removed computer ends the stage at its next tick instead of polling out its deadline.
    wait: (milliseconds) =>
      new Promise((resolve, reject) =>
        setTimeout(() => (alive() ? resolve() : reject(new Error('host_removed'))), milliseconds)
      ),
    // The host words its own updater failures; other codes are worded by the sheet.
    describeError: (error) =>
      error instanceof RemoteServerUpdaterStatusError
        ? error.status.message
        : error instanceof Error
          ? error.message
          : String(error)
  }
}
