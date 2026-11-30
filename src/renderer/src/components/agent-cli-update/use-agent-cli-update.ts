import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import {
  agentCliUpdateHostCheckable,
  agentCliUpdateHostKey,
  agentCliUpdateHostOnline,
  agentCliUpdateHostTarget,
  type AgentCliUpdateRun
} from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  isAgentCliUpdateAgent,
  type AgentCliUpdate
} from '../../../../shared/agent-launch/installation/agent-cli-update'
import { openAgentCliUpdateFailure } from './agent-cli-update-failure-modal'
import {
  agentCliUpdateBusy,
  agentCliUpdateStartable
} from '../../../../shared/agent-launch/installation/agent-cli-update-runs'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type AgentCliUpdateView = {
  /** Set while the user's own CLI on this host is behind its latest release. */
  update: AgentCliUpdate | null
  run: Exclude<AgentCliUpdateRun, { phase: 'verified' | 'legacy-complete' }> | null
  /** True after an update for this CLI succeeded on this host during this app session. */
  updated?: boolean
  canStart: boolean
  check?: () => Promise<void>
  /** The one update action every entry point shares; resolves true once the CLI is current. */
  start: () => Promise<boolean>
  /** Opens the failed run's dialog; its Try again calls `tryAgain`, else `start`. */
  openFailure: (tryAgain?: () => unknown) => void
}

/** One agent's CLI update on one host, read from the state the status bar item also shows. */
export function useAgentCliUpdate(
  target: RuntimeClientTarget | null | undefined,
  agent: string | undefined
): AgentCliUpdateView {
  const key = target ? agentCliUpdateHostKey(target) : null
  const supported = agent !== undefined && isAgentCliUpdateAgent(agent) ? agent : null
  const host = useAppStore((s) => (key === null ? undefined : s.agentCliUpdates.get(key)))
  const online = useAppStore((s) => key !== null && agentCliUpdateHostOnline(s, key))
  // A refused or replaced peer gets no Check; an offline one under the same pairing keeps it.
  const checkable = useAppStore((s) => key !== null && agentCliUpdateHostCheckable(s, key))
  const update = (supported && host?.updates.find((entry) => entry.agent === supported)) || null
  const recorded = (supported && host?.runs[supported]) || null
  const run =
    recorded?.phase === 'verified' || recorded?.phase === 'legacy-complete' ? null : recorded
  const start = useCallback(() => {
    const state = useAppStore.getState()
    if (key === null || !supported || !agentCliUpdateHostOnline(state, key)) {
      return Promise.resolve(false)
    }
    const current = state.agentCliUpdates.get(key)
    const row = {
      agent: supported,
      update: current?.updates.find((entry) => entry.agent === supported) ?? null,
      run: current?.runs[supported] ?? null
    }
    return agentCliUpdateBusy(row) || agentCliUpdateStartable(row)
      ? state.runAgentCliUpdate(agentCliUpdateHostTarget(key), supported)
      : Promise.resolve(false)
  }, [key, supported])
  const openFailure = useCallback(
    (tryAgain?: () => unknown) => {
      if (key !== null && supported !== null) {
        openAgentCliUpdateFailure({ hostKey: key, agent: supported, tryAgain: tryAgain ?? start })
      }
    },
    [key, supported, start]
  )
  const check = useCallback(
    () =>
      key === null
        ? Promise.resolve()
        : useAppStore.getState().checkAgentCliUpdatesOnOpen(agentCliUpdateHostTarget(key), true),
    [key]
  )
  return {
    update,
    run,
    updated: Boolean(supported && host?.updated?.[supported]),
    canStart: !!supported && online && agentCliUpdateStartable({ agent: supported, update, run }),
    start,
    openFailure,
    ...(checkable && run?.phase === 'failed' && (run.unknown || run.blocked) ? { check } : {})
  }
}
