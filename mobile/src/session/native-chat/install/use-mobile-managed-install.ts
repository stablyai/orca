import { useCallback, useSyncExternalStore } from 'react'
import * as z from 'zod'
import type { ManagedRuntimeInstallState } from '../../../../../src/shared/agent-launch/installation/managed-runtime-install'
import { createListenerSet } from '../../../../../src/shared/collections/listener-set'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

export type MobileManagedInstall = Pick<
  ManagedRuntimeInstallState,
  'available' | 'source' | 'downloadBytes'
> & {
  operation: Pick<
    NonNullable<ManagedRuntimeInstallState['operation']>,
    'id' | 'kind' | 'phase' | 'downloadedBytes' | 'totalBytes' | 'error'
  > | null
}

const stateSchema: z.ZodType<MobileManagedInstall> = z.object({
  available: z.boolean(),
  source: z.enum(['managed', 'external']).nullable(),
  downloadBytes: z.number().optional(),
  operation: z
    .object({
      id: z.string(),
      kind: z.enum(['install', 'remove']),
      phase: z.enum([
        'downloading',
        'extracting',
        'verifying',
        'removing',
        'succeeded',
        'failed',
        'cancelled'
      ]),
      downloadedBytes: z.number(),
      totalBytes: z.number().nullable(),
      error: z.string().optional()
    })
    .nullable()
})

const streamOverSchema = z.object({ type: z.enum(['end', 'error']) })

type ManagedInstallFeed = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => MobileManagedInstall | null
}

// One per connection and agent, kept: a phone cannot end a single subscription on its computer.
const feeds = new WeakMap<RpcClient, Map<string, ManagedInstallFeed>>()

export function mobileManagedInstallFeed(client: RpcClient, agent: string): ManagedInstallFeed {
  const ofClient = feeds.get(client) ?? new Map<string, ManagedInstallFeed>()
  feeds.set(client, ofClient)
  const existing = ofClient.get(agent)
  if (existing) {
    return existing
  }
  const listeners = createListenerSet()
  let state: MobileManagedInstall | null = null
  let open = false
  const feed: ManagedInstallFeed = {
    subscribe: (listener) => {
      const stop = listeners.subscribe(listener)
      if (!open) {
        open = true
        const release = client.subscribe('managedRuntime.subscribe', { agent }, (frame) => {
          const parsed = stateSchema.safeParse(frame)
          if (parsed.success) {
            state = parsed.data
            listeners.notify()
          } else if (streamOverSchema.safeParse(frame).success) {
            // The next visit asks again.
            open = false
            queueMicrotask(() => release())
          }
        })
      }
      return stop
    },
    getSnapshot: () => state
  }
  ofClient.set(agent, feed)
  return feed
}

const NOOP = (): void => {}

/** Orca's own install of `agent` on the chat's host, followed while shown; null until the host says. */
export function useMobileManagedInstall(
  client: RpcClient | null,
  agent: string,
  shown: boolean
): MobileManagedInstall | null {
  const feed = client && shown ? mobileManagedInstallFeed(client, agent) : null
  const subscribe = useCallback((listener: () => void) => feed?.subscribe(listener) ?? NOOP, [feed])
  const getSnapshot = useCallback(() => feed?.getSnapshot() ?? null, [feed])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
