import type { RemoteServerUpdaterSnapshot } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { RemoteServerUpdateStageTransport } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-stages'
import { RemoteServerUpdaterStatusError } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-updater-polling'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { errorMessage } from '../../../../../src/shared/errors/error-message'
import { scopeRpcClientToExecutionHost } from '../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { translate } from '../../../i18n/mobile-i18n'
import { checkHostUpdater } from './host-orca-update-check'
import { hostUpdaterFailureText } from './host-orca-update-failure-copy'

type RuntimeExecutionHostId = `runtime:${string}`
import { updaterDownload, updaterInstall, updaterStatusRead } from './host-orca-update-operations'

export const STATUS_READ_TIMEOUT_MS = 15_000
// The restart wait reads status and then asks why the old process failed; one read serves both.
const SAME_TICK_MS = 250

// A server the computer reaches is updated through the computer's connection, so its key names both.
const SERVER_KEY_SEPARATOR = '\u0000'

/** The store key for the computer's own Orca, or for a server the computer reaches. */
export function hostOrcaUpdateKey(hostId: string, server?: RuntimeExecutionHostId): string {
  return server ? `${hostId}${SERVER_KEY_SEPARATOR}${server}` : hostId
}

/** The paired computer whose connection a key's calls go through, and the server they name if any. */
export function hostOrcaUpdateTarget(key: string): {
  hostId: string
  server: RuntimeExecutionHostId | null
} {
  const [hostId = key, server] = key.split(SERVER_KEY_SEPARATOR)
  const parsed = server ? parseExecutionHostId(server) : null
  return { hostId, server: parsed?.kind === 'runtime' ? parsed.id : null }
}

/** Whether a key belongs to this paired computer: its own Orca or one of its servers. */
export function hostOrcaUpdateKeyOwnedBy(key: string, hostId: string): boolean {
  return hostOrcaUpdateTarget(key).hostId === hostId
}

export function connectedClient(connections: RpcClientContextValue, key: string): RpcClient {
  const { hostId, server } = hostOrcaUpdateTarget(key)
  const client = connections.getAllClients().find((entry) => entry.hostId === hostId)?.client
  if (!client) {
    throw new Error('host_not_connected')
  }
  // The computer forwards a call tagged with the server to that server's own updater.
  return server ? scopeRpcClientToExecutionHost(client, server) : client
}

export function isUpdateTargetConnected(connections: RpcClientContextValue, key: string): boolean {
  const { hostId } = hostOrcaUpdateTarget(key)
  const entry = connections.getAllClients().find((one) => one.hostId === hostId)
  return entry?.client.getState() === 'connected'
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
    check: (_id, options) => checkHostUpdater(client(), options),
    download: async () => updaterDownload.interpret(await updaterDownload.request(client())),
    install: async (_id, options) =>
      updaterInstall.interpret(await updaterInstall.request(client(), options ?? {})),
    // A removed computer ends the stage at its next tick instead of polling out its deadline.
    wait: (milliseconds) =>
      new Promise((resolve, reject) =>
        setTimeout(() => (alive() ? resolve() : reject(new Error('host_removed'))), milliseconds)
      ),
    // The host words its own updater failures (known codes in the phone's language); the sheet words other codes.
    describeError: (error) =>
      error instanceof RemoteServerUpdaterStatusError
        ? hostUpdaterFailureText(error.status, translate)
        : errorMessage(error)
  }
}
