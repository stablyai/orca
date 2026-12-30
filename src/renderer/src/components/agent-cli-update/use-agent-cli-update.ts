import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  agentCliUpdateHostKey,
  agentCliUpdateHostTarget,
  type AgentCliUpdateRun
} from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  isAgentCliUpdateAgent,
  type AgentCliChannelLag,
  type AgentCliUpdate
} from '#shared/agent-launch/installation/agent-cli-update'
import { openAgentCliUpdateFailure } from './agent-cli-update-failure-modal'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export type AgentCliUpdateView = {
  /** Set while the user's own CLI on this host is behind its latest release. */
  update: AgentCliUpdate | null
  /** Set while Orca's model list requires a newer CLI than this install channel publishes. */
  channelLag?: AgentCliChannelLag | null
  /** The version last read there; absent until a check has. */
  installedVersion?: string | null
  run: AgentCliUpdateRun | null
  /** True after an update for this CLI succeeded on this host during this app session. */
  updated?: boolean
  /** The one update action every entry point shares; resolves true once the CLI is current. */
  start: () => Promise<boolean>
  /** Opens the failed run's dialog; its Try again calls `tryAgain`, else `start`. */
  openFailure: (tryAgain?: () => unknown) => void
}

/** One agent's CLI update on one host, read from the state the status bar item also shows. */
export function useAgentCliUpdate(
  target: RuntimeClientTarget | null | undefined,
  agent: string | undefined,
  /** The chat whose refused request its host carries on once `start` lands. */
  sessionId?: string
): AgentCliUpdateView {
  const key = target ? agentCliUpdateHostKey(target) : null
  const supported = agent !== undefined && isAgentCliUpdateAgent(agent) ? agent : null
  const host = useAppStoreKey('agentCliUpdates', (agentCliUpdates) =>
    key === null ? undefined : agentCliUpdates.get(key)
  )
  const start = useCallback(
    () =>
      key === null || supported === null
        ? Promise.resolve(false)
        : useAppStore
            .getState()
            .runAgentCliUpdate(agentCliUpdateHostTarget(key), supported, sessionId),
    [key, supported, sessionId]
  )
  const openFailure = useCallback(
    (tryAgain?: () => unknown) => {
      if (key !== null && supported !== null) {
        openAgentCliUpdateFailure({ hostKey: key, agent: supported, tryAgain: tryAgain ?? start })
      }
    },
    [key, supported, start]
  )
  const update = (supported && host?.updates.find((entry) => entry.agent === supported)) || null
  return {
    update,
    channelLag:
      (supported && host?.channelLags?.find((entry) => entry.agent === supported)) || null,
    installedVersion: update?.installedVersion ?? (supported ? host?.installed?.[supported] : null),
    run: (supported && host?.runs[supported]) || null,
    updated: Boolean(supported && host?.updated?.[supported]),
    start,
    openFailure
  }
}
