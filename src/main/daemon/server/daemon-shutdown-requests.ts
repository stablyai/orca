import type { DaemonRequestRouterOptions } from './daemon-request-router'

type ShutdownOptions = Pick<
  DaemonRequestRouterOptions,
  'connections' | 'admission' | 'host' | 'relays' | 'lifecycle' | 'log'
>

/** Live-handover admission fence: only the requesting client, no in-flight spawns, no relays. */
export function daemonIdleExceptSessions(options: ShutdownOptions, clientId: string): boolean {
  const client = options.connections.get(clientId)
  return (
    client !== undefined &&
    client.streamSocket !== null &&
    options.connections.size === 1 &&
    options.admission.inFlight === 0 &&
    options.connections.hasOnlyTransportsFor(client) &&
    options.relays.idle()
  )
}

/** A daemon still owning any terminal or chat agent never retires on request. */
export function answerShutdownIfIdle(
  options: ShutdownOptions,
  clientId: string,
  requestId: string
): { retiring: boolean } {
  const client = options.connections.get(clientId)
  const retiring =
    client !== undefined &&
    daemonIdleExceptSessions(options, clientId) &&
    options.host.listSessions().length === 0
  if (retiring) {
    options.lifecycle.retireAfterIdleReply(clientId, requestId, client.controlSocket)
  }
  return { retiring }
}

export async function answerExportSessions(
  options: ShutdownOptions,
  clientId: string,
  requestId: string,
  payload: {
    targetSocketPath: string
    targetToken: string
    senderBinPath?: string
    retire?: boolean
  },
  exportSessions: (
    targetSocketPath: string,
    targetToken: string,
    senderBinPath?: string
  ) => Promise<{ exported: number; sessionIds: string[] }>
): Promise<{ exported: number; sessionIds: string[]; retiring?: boolean }> {
  if (payload.retire === true && !daemonIdleExceptSessions(options, clientId)) {
    throw new Error(
      'Daemon owns live relays, other clients, or in-flight spawns; refusing handover export'
    )
  }
  const exported = await exportSessions(
    payload.targetSocketPath,
    payload.targetToken,
    payload.senderBinPath
  )
  if (payload.retire !== true) {
    return exported
  }
  return { ...exported, ...answerShutdownIfIdle(options, clientId, requestId) }
}

export async function answerShutdown(
  options: ShutdownOptions,
  clientId: string,
  requestId: string,
  killSessions: boolean
): Promise<Record<string, never>> {
  options.log.log('shutdown', {
    reason: 'rpc',
    killSessions: killSessions === true
  })
  const serverClose = options.lifecycle.beginOrdinaryShutdownFence()
  if (killSessions) {
    // Both finish before shutdown goes on, even when one of them fails.
    const disposed = await Promise.allSettled([options.host.dispose(), options.relays.dispose()])
    const failure = disposed.find((result) => result.status === 'rejected')
    if (failure) {
      const error: unknown = failure.reason
      options.log.log('shutdown-dispose-failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
  const controlSocket = options.connections.get(clientId)?.controlSocket
  if (controlSocket) {
    options.lifecycle.deferRpcShutdownUntilReply(clientId, requestId, controlSocket, serverClose)
  } else {
    options.lifecycle.finishRpcShutdownWithoutReply(serverClose)
  }
  return {}
}
