import type { AppState } from '../../types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { AGENT_CLI_UPDATE_VERIFICATION_CAPABILITY } from '../../../../../shared/agent-launch/installation/agent-cli-update'

export function agentCliUpdateHostOnline(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'>,
  key: string
): boolean {
  if (key === '') {
    return true
  }
  const host = state.runtimeStatusByEnvironmentId.get(key)
  return (
    !state.removedRuntimeEnvironmentIds.has(key) &&
    !!host?.status &&
    host.snapshot?.transport !== 'disconnected' &&
    !host.snapshot?.retired
  )
}

export function agentCliUpdateCardHostEligible(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'>,
  key: string
): boolean {
  return agentCliUpdateHostOnline(state, key) && agentCliUpdateHostVerifies(state, key)
}

/** '' is this computer; otherwise the paired server's environment id. */
export function agentCliUpdateHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? '' : target.environmentId
}

export function agentCliUpdateHostTarget(key: string): RuntimeClientTarget {
  return key === '' ? { kind: 'local' } : { kind: 'environment', environmentId: key }
}

export function agentCliUpdateHostVerifies(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  key: string
): boolean {
  return (
    key === '' ||
    lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(key))?.capabilities?.includes(
      AGENT_CLI_UPDATE_VERIFICATION_CAPABILITY
    ) === true
  )
}

/**
 * Whether a Check may ask this host: its current pairing, not removed and not refusing contact.
 * An offline peer under the same pairing stays checkable, since an explicit Check wakes it.
 */
export function agentCliUpdateHostCheckable(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'>,
  key: string
): boolean {
  return (
    key === '' ||
    (!!getRuntimeEnvironmentRegistration(key) &&
      !state.removedRuntimeEnvironmentIds.has(key) &&
      !isRuntimeHostContactRevoked(state.runtimeStatusByEnvironmentId.get(key)))
  )
}

export type AgentCliUpdateHostFlags = { online: boolean; eligible: boolean; checkable: boolean }

/**
 * Each host with update state, as one string: a stable selector answer, so a status update of a
 * host that changes none of these flags re-renders nothing.
 */
export function agentCliUpdateHostFlagsKey(
  state: Pick<
    AppState,
    'agentCliUpdates' | 'runtimeStatusByEnvironmentId' | 'removedRuntimeEnvironmentIds'
  >
): string {
  let key = ''
  for (const host of state.agentCliUpdates.keys()) {
    const online = agentCliUpdateHostOnline(state, host)
    key += `${host}\t${online ? 1 : 0}${online && agentCliUpdateHostVerifies(state, host) ? 1 : 0}${agentCliUpdateHostCheckable(state, host) ? 1 : 0}\n`
  }
  return key
}

export function parseAgentCliUpdateHostFlags(
  key: string
): ReadonlyMap<string, AgentCliUpdateHostFlags> {
  const flags = new Map<string, AgentCliUpdateHostFlags>()
  for (const line of key.split('\n')) {
    const tab = line.lastIndexOf('\t')
    if (tab !== -1) {
      const bits = line.slice(tab + 1)
      flags.set(line.slice(0, tab), {
        online: bits[0] === '1',
        eligible: bits[1] === '1',
        checkable: bits[2] === '1'
      })
    }
  }
  return flags
}
