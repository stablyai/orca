import { errorMessage } from '#shared/errors/error-message'
import { useEffect, useEffectEvent, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { FLEET_SNAPSHOT_UNREADABLE } from './use-fleet-dashboard'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  FLEET_HOST_AGENTS_MIN_INTERVAL_MS,
  FLEET_HOST_AGENTS_PS_PARAMS,
  readFleetHostAgents,
  type FleetHostAgents
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-agents'

/** A host's agents as its own runtime lists them; unreachable is a host this client cannot ask. */
export type HostAgentsState =
  | { kind: 'unreachable' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'agents'; agents: FleetHostAgents }

// The last answer per host, shared by every view of it, so the throttle holds across rows and cards.
const lastRead = new Map<string, { at: number; state: HostAgentsState }>()

function targetKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `env:${target.environmentId}`
}

async function readAgents(target: RuntimeClientTarget): Promise<HostAgentsState> {
  try {
    const reply = await callRuntimeRpc(target, 'worktree.ps', FLEET_HOST_AGENTS_PS_PARAMS, {
      background: true
    })
    const agents = readFleetHostAgents(reply)
    return agents
      ? { kind: 'agents', agents }
      : { kind: 'error', message: FLEET_SNAPSHOT_UNREADABLE }
  } catch (error) {
    return { kind: 'error', message: errorMessage(error) }
  }
}

/** Reads the host's worktree.ps while enabled (an expanded row, a detailed card), again when the
 *  revision (the fleet snapshot's time) moves, at most once per FLEET_HOST_AGENTS_MIN_INTERVAL_MS. */
export function useHostAgents(
  target: RuntimeClientTarget | null,
  revision: string | null,
  enabled = true
): HostAgentsState {
  const key = target ? targetKey(target) : null
  const [state, setState] = useState<HostAgentsState>(() =>
    key ? (lastRead.get(key)?.state ?? { kind: 'loading' }) : { kind: 'unreachable' }
  )
  // key names the target; a new object for the same host is not a new read.
  const currentTarget = useEffectEvent(() => target)
  useEffect(() => {
    const readTarget = currentTarget()
    if (!readTarget || !key) {
      setState({ kind: 'unreachable' })
      return
    }
    const cached = lastRead.get(key)
    if (cached) {
      setState(cached.state)
    }
    if (!enabled) {
      return
    }
    let live = true
    const wait = cached
      ? Math.max(0, cached.at + FLEET_HOST_AGENTS_MIN_INTERVAL_MS - Date.now())
      : 0
    const timer = setTimeout(() => {
      lastRead.set(key, { at: Date.now(), state: cached?.state ?? { kind: 'loading' } })
      void readAgents(readTarget).then((next) => {
        lastRead.set(key, { at: Date.now(), state: next })
        if (live) {
          setState(next)
        }
      })
    }, wait)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [key, revision, enabled])
  return state
}
