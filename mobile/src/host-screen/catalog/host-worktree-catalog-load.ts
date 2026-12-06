import { useSyncExternalStore } from 'react'
import type { HostQueryFetchMeta } from '../../query/host-query'
import { readViewBase } from '../../query/host-read-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { pageConnectionStamp } from '../../worktree/catalog/worktree-page-capability'
import {
  isTerminalWorktreeCatalogError,
  WorktreeCatalogReadError
} from '../../worktree/catalog/worktree-catalog-read-error'

export type CatalogRecoveryIntent = 'retry' | 'pull'
type Intent = 'background' | CatalogRecoveryIntent

type CatalogRecovery = {
  load: CatalogLoad
  connection: string
  intent: CatalogRecoveryIntent
  fresh: boolean
  started: boolean
  isCurrent: () => boolean
}
const explicitReads = new WeakMap<HostQueryFetchMeta, CatalogRecovery>()
type Load = {
  phase: 'idle' | 'loading'
  intent: Intent
  transient?: { rows: Worktree[]; connection: string }
  failure?: { error: unknown; intent: Intent; connection: string }
}
const IDLE: Load = { phase: 'idle', intent: 'background' }
const emptySubscribe = () => () => {}
const idleSnapshot = () => IDLE

class CatalogLoad {
  private state = IDLE
  private active?: symbol
  private terminal?: { error: unknown; connection: string }
  private readonly listeners = new Set<() => void>()

  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  allowsAutomaticRead(connection: string): boolean {
    return this.terminal?.connection !== connection
  }

  start(connection: string, signal: AbortSignal | undefined, fetchMeta?: HostQueryFetchMeta) {
    const recovery = fetchMeta ? explicitReads.get(fetchMeta) : undefined
    if (
      recovery &&
      (recovery.started ||
        recovery.load !== this ||
        recovery.connection !== connection ||
        !recovery.isCurrent())
    ) {
      throw new WorktreeCatalogReadError('not_connected')
    }
    if (this.terminal && !this.allowsAutomaticRead(connection) && !recovery) {
      throw this.terminal.error
    }
    if (recovery) {
      recovery.started = true
    }
    const token = Symbol()
    const intent = recovery?.intent ?? 'background'
    const fresh = recovery?.fresh === true
    this.active = token
    let currentConnection = connection
    const held = this.state.transient
    this.publish({
      phase: 'loading',
      intent,
      failure: this.state.failure,
      transient: fresh && held?.connection === connection ? held : undefined
    })
    return {
      fresh,
      beginAttempt: (owner: string) => {
        currentConnection = owner
        const prefix = this.state.transient
        if (this.active === token && prefix && (!fresh || prefix.connection !== owner)) {
          this.publish({ ...this.state, transient: undefined })
        }
      },
      paint: (rows: Worktree[]) => {
        if (this.active === token && !signal?.aborted && rows.length > 0) {
          this.publish({ ...this.state, transient: { rows, connection: currentConnection } })
        }
      },
      finish: (admitted: boolean, error: unknown) => {
        if (this.active === token) {
          this.active = undefined
          if (!signal?.aborted) {
            this.terminal = isTerminalWorktreeCatalogError(error)
              ? { error, connection: currentConnection }
              : undefined
          }
          this.publish({
            phase: 'idle',
            intent,
            failure: signal?.aborted
              ? this.state.failure
              : error
                ? { error, intent, connection: currentConnection }
                : undefined,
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

export function armHostCatalogRecovery(
  client: RpcClient,
  hostId: string,
  connection: string,
  intent: CatalogRecoveryIntent,
  fresh: boolean,
  isCurrent: () => boolean
) {
  const meta: HostQueryFetchMeta = {}
  const recovery = {
    load: hostWorktreeCatalogLoad(client, hostId),
    connection,
    intent,
    fresh,
    started: false,
    isCurrent
  }
  explicitReads.set(meta, recovery)
  return {
    meta,
    started: () => recovery.started,
    clear: () => explicitReads.delete(meta)
  }
}

export function canAutomaticallyReadHostCatalog(client: RpcClient, hostId: string): boolean {
  return hostWorktreeCatalogLoad(client, hostId).allowsAutomaticRead(pageConnectionStamp(client))
}

export function useHostWorktreeCatalogLoad(client: RpcClient | null, hostId: string): Load {
  const load = client ? hostWorktreeCatalogLoad(client, hostId) : null
  return useSyncExternalStore(load?.subscribe ?? emptySubscribe, load?.snapshot ?? idleSnapshot)
}
