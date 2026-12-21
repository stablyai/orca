import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { OrcaAdapterError, type OrcaRpcRequest, type OrcaRpcTransport } from './types'

export type WebSocketTransportOptions = {
  readonly endpointForProfile: (profileId: string) => string
  readonly tokenForProfile?: (profileId: string) => string | undefined
  readonly timeoutMs?: number
}

/**
 * Thin JSON-RPC WebSocket transport to a Tailscale-pinned orcad server.
 * Opens a short-lived authenticated call per request so quibo-engine stays stateless.
 */
export function createWebSocketOrcaTransport(
  options: WebSocketTransportOptions
): OrcaRpcTransport {
  const timeoutMs = options.timeoutMs ?? 15_000

  return {
    call<TResult = unknown>(request: OrcaRpcRequest): Promise<TResult> {
      const endpoint = options.endpointForProfile(request.profileId)
      const token = options.tokenForProfile?.(request.profileId)
      const id = randomUUID()

      return new Promise<TResult>((resolve, reject) => {
        const headers: Record<string, string> = {}
        if (token) {
          headers.authorization = `Bearer ${token}`
        }

        const ws = new WebSocket(endpoint, { headers })
        let settled = false

        const finish = (err: Error | null, value?: TResult) => {
          if (settled) {return}
          settled = true
          clearTimeout(timer)
          try {
            ws.close()
          } catch {
            // ignore close errors on already-closed socket
          }
          if (err) {reject(err)}
          else {resolve(value as TResult)}
        }

        const timer = setTimeout(() => {
          finish(
            new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `orcad RPC "${request.method}" on profile "${request.profileId}" timed out after ${timeoutMs}ms.`
            )
          )
        }, timeoutMs)

        ws.on('open', () => {
          ws.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              method: request.method,
              params: request.params
            })
          )
        })

        ws.on('message', (raw) => {
          try {
            const parsed = JSON.parse(String(raw)) as {
              id?: string
              result?: TResult
              error?: { message?: string }
            }
            if (parsed.id !== id) {return}
            if (parsed.error) {
              finish(
                new OrcaAdapterError(
                  'TRANSPORT_ERROR',
                  parsed.error.message ?? `orcad RPC "${request.method}" failed.`
                )
              )
              return
            }
            finish(null, parsed.result)
          } catch (error) {
            finish(
              new OrcaAdapterError(
                'TRANSPORT_ERROR',
                `Invalid JSON-RPC response from orcad: ${error instanceof Error ? error.message : String(error)}`
              )
            )
          }
        })

        ws.on('error', (error) => {
          finish(
            new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `orcad WebSocket error on "${request.profileId}": ${error.message}`
            )
          )
        })
      })
    }
  }
}

export type InMemoryOrcaState = {
  readonly botsByProfile: Map<string, Map<string, { id: string; name: string; soul?: string }>>
  readonly automationsByProfile: Map<
    string,
    Map<string, { id: string; name: string; schedule: string; enabled: boolean }>
  >
  readonly calls: OrcaRpcRequest[]
}

/**
 * In-memory per-profile fake transport for fast deterministic contract & isolation tests.
 */
export function createInMemoryOrcaTransport(): {
  readonly transport: OrcaRpcTransport
  readonly state: InMemoryOrcaState
} {
  const state: InMemoryOrcaState = {
    botsByProfile: new Map(),
    automationsByProfile: new Map(),
    calls: []
  }

  const getBots = (profileId: string) => {
    let map = state.botsByProfile.get(profileId)
    if (!map) {
      map = new Map()
      state.botsByProfile.set(profileId, map)
    }
    return map
  }

  const getAutos = (profileId: string) => {
    let map = state.automationsByProfile.get(profileId)
    if (!map) {
      map = new Map()
      state.automationsByProfile.set(profileId, map)
    }
    return map
  }

  const transport: OrcaRpcTransport = {
    async call<TResult = unknown>(request: OrcaRpcRequest): Promise<TResult> {
      state.calls.push(request)
      const { profileId, method, params } = request

      switch (method) {
        case 'bots.groups.list':
          return Array.from(getBots(profileId).values()) as TResult
        case 'bots.groups.create': {
          const id = String(params.id ?? `bot-${getBots(profileId).size + 1}`)
          const entry = {
            id,
            name: String(params.name ?? id),
            soul: typeof params.soul === 'string' ? params.soul : undefined
          }
          getBots(profileId).set(id, entry)
          return entry as TResult
        }
        case 'bots.groups.send': {
          const botId = String(params.botId ?? '')
          if (!getBots(profileId).has(botId)) {
            throw new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `Bot "${botId}" not found in profile "${profileId}".`
            )
          }
          return { delivered: true, profileId, botId } as TResult
        }
        case 'bots.groups.stop':
          return { stopped: true, profileId, botId: String(params.botId ?? '') } as TResult
        case 'bots.groups.delete': {
          const botId = String(params.botId ?? '')
          const deleted = getBots(profileId).delete(botId)
          return { deleted, profileId, botId } as TResult
        }
        case 'automation.list':
          return Array.from(getAutos(profileId).values()) as TResult
        case 'automation.create': {
          const id = String(params.id ?? `auto-${getAutos(profileId).size + 1}`)
          const entry = {
            id,
            name: String(params.name ?? id),
            schedule: String(params.schedule ?? ''),
            enabled: params.enabled !== false
          }
          getAutos(profileId).set(id, entry)
          return entry as TResult
        }
        case 'automation.update': {
          const id = String(params.id ?? '')
          const existing = getAutos(profileId).get(id)
          if (!existing) {
            throw new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `Automation "${id}" not found in profile "${profileId}".`
            )
          }
          const updated = {
            ...existing,
            name: typeof params.name === 'string' ? params.name : existing.name,
            schedule: typeof params.schedule === 'string' ? params.schedule : existing.schedule,
            enabled: typeof params.enabled === 'boolean' ? params.enabled : existing.enabled
          }
          getAutos(profileId).set(id, updated)
          return updated as TResult
        }
        case 'automation.delete': {
          const id = String(params.id ?? '')
          return { deleted: getAutos(profileId).delete(id), profileId, id } as TResult
        }
        case 'automation.runNow': {
          const id = String(params.id ?? '')
          if (!getAutos(profileId).has(id)) {
            throw new OrcaAdapterError(
              'TRANSPORT_ERROR',
              `Automation "${id}" not found in profile "${profileId}".`
            )
          }
          return { runId: `run-${id}`, profileId } as TResult
        }
        case 'automation.runs':
          return [] as TResult
        default:
          return { ok: true, profileId, method, params } as TResult
      }
    }
  }

  return { transport, state }
}
