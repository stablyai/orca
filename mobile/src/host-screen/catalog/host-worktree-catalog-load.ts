import { useSyncExternalStore } from 'react'
import { readViewBase } from '../../query/host-read-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

type Intent = 'background' | 'retry' | 'pull'
type Load = {
  phase: 'idle' | 'loading'
  intent: Intent
  transient?: Worktree[]
  failure?: { error: unknown; intent: Intent }
}
const IDLE: Load = { phase: 'idle', intent: 'background' }
const emptySubscribe = () => () => {}
const idleSnapshot = () => IDLE

class CatalogLoad {
  private state = IDLE
  private pending?: { intent: Intent }
  private active?: symbol
  private readonly listeners = new Set<() => void>()

  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  requestIntent(intent: 'retry' | 'pull'): () => void {
    const request = { intent }
    this.pending = request
    return () => {
      if (this.pending === request) {
        this.pending = undefined
      }
    }
  }

  start(signal: AbortSignal | undefined) {
    const token = Symbol()
    const intent = this.pending?.intent ?? 'background'
    this.pending = undefined
    this.active = token
    this.publish({ ...this.state, phase: 'loading', intent })
    return {
      paint: (rows: Worktree[]) => {
        if (this.active === token && !signal?.aborted && rows.length > 0) {
          this.publish({ ...this.state, transient: rows })
        }
      },
      finish: (admitted: boolean, error: unknown) => {
        if (this.active === token) {
          this.active = undefined
          this.publish({
            phase: 'idle',
            intent,
            failure: signal?.aborted ? this.state.failure : error ? { error, intent } : undefined,
            transient: admitted ? undefined : this.state.transient
          })
        }
      }
    }
  }

  private publish(value: Load): void {
    this.state = value
    for (const listener of this.listeners) {
      listener()
    }
  }
}

const loadsByClient = new WeakMap<RpcClient, Map<string, CatalogLoad>>()

export function hostWorktreeCatalogLoad(client: RpcClient, hostId: string): CatalogLoad {
  const base = readViewBase(client)
  let loads = loadsByClient.get(base)
  if (!loads) {
    loads = new Map()
    loadsByClient.set(base, loads)
  }
  let load = loads.get(hostId)
  if (!load) {
    load = new CatalogLoad()
    loads.set(hostId, load)
  }
  return load
}

export function useHostWorktreeCatalogLoad(client: RpcClient | null, hostId: string): Load {
  const load = client ? hostWorktreeCatalogLoad(client, hostId) : null
  return useSyncExternalStore(load?.subscribe ?? emptySubscribe, load?.snapshot ?? idleSnapshot)
}
