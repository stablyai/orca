import { useCallback, useEffect, useMemo } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchSurface } from '../../../../src/shared/agent-launch/contracts/agent-launch-surface'
import type { NativeChatDefaultSettings } from '../../../../src/shared/agent-launch/choices/structured-native-chat-launch-route'
import { useMobileRegisteredAgents } from '../native-chat/agent-session/use-mobile-registered-agent'
import { useSerializedStoredState } from '../../storage/use-serialized-stored-state'
import { loadNewAgentSurface, saveNewAgentSurface } from '../../storage/session-view-preferences'
import { resolveNewTabAgentSurfaces, type NewTabAgentSurfaces } from './new-tab-agent-surface'
import {
  normalizeAgentDefaultSurface,
  normalizeNativeChatProviderChoices
} from '../../../../src/shared/native-chat/settings/native-chat-providers'

/** The Chat or CLI switch of New tab and New workspace; null where the host can't take a pick. */
export type NewTabAgentSurfaceChoice = {
  selected: AgentLaunchSurface | undefined
  onSelect: (surface: AgentLaunchSurface) => void
}

/** The phone's one stored Chat or CLI pick, resolved against a host's settings and chat agents. */
export function useMobileAgentSurfaceChoice(args: {
  client: RpcClient | null
  connected: boolean
  /** The host has the structured-session capability. */
  structuredHost: boolean
  hostSettings: unknown
  agents: readonly TuiAgent[]
  open: boolean
  prefetch: boolean
  /** Hide the switch until the host's settings and chat agents have loaded; a launch before that still sends the saved pick. */
  requireListedChatAgents?: boolean
}): {
  surfaces: NewTabAgentSurfaces | null
  surfaceChoice: NewTabAgentSurfaceChoice | null
  /** The stored pick itself; null until one was made, where `surfaceChoice` shows the host's default. */
  picked: AgentLaunchSurface | null
} {
  const { structuredHost, agents, open } = args
  // The host runs an agent as a chat only when its agents list has it.
  const registered = useMobileRegisteredAgents(
    args.client,
    args.connected && structuredHost && open
  )
  const picked = useSerializedStoredState<AgentLaunchSurface | null>(
    null,
    loadNewAgentSurface,
    saveNewAgentSurface
  )
  const { refresh, setValue, persist } = picked
  useEffect(() => {
    if (args.prefetch) {
      refresh()
    }
  }, [args.prefetch, refresh])
  // Every open re-reads it: another mounted session may have saved a newer pick.
  useEffect(() => {
    if (open) {
      refresh()
    }
  }, [open, refresh])
  const settingsPending = args.requireListedChatAgents === true && !args.hostSettings
  const sendsPickEarly = settingsPending && picked.value !== null
  const hostDefaults = useMemo(
    // Why: a saved pick wins over the host's default, so it needs no settings; null only lets it resolve.
    () => (sendsPickEarly ? null : nativeChatDefaultsOf(args.hostSettings)),
    [args.hostSettings, sendsPickEarly]
  )
  const surfaces = useMemo(
    () =>
      structuredHost
        ? resolveNewTabAgentSurfaces({
            agents,
            chatAgents: registered && new Set(registered.map((row) => row.agent)),
            picked: picked.value,
            hostDefaults
          })
        : null,
    [agents, hostDefaults, picked.value, registered, structuredHost]
  )
  const onSelect = useCallback(
    (surface: AgentLaunchSurface) => {
      setValue(surface)
      persist(surface)
    },
    [persist, setValue]
  )
  const offered = !args.requireListedChatAgents || (registered !== undefined && !settingsPending)
  const surfaceChoice = useMemo(
    () => (surfaces && offered ? { selected: surfaces.selected, onSelect } : null),
    [offered, onSelect, surfaces]
  )
  return { surfaces, surfaceChoice, picked: picked.value }
}

/** Absent on hosts older than the field, which keep deciding each launch themselves. */
function nativeChatDefaultsOf(settings: unknown): NativeChatDefaultSettings | null | undefined {
  if (!settings || typeof settings !== 'object' || !('nativeChatDefaults' in settings)) {
    return undefined
  }
  const defaults = settings.nativeChatDefaults
  if (defaults === null) {
    return null
  }
  if (!defaults || typeof defaults !== 'object') {
    return undefined
  }
  return {
    agentDefaultSurface: normalizeAgentDefaultSurface(
      'agentDefaultSurface' in defaults ? defaults.agentDefaultSurface : undefined
    ),
    nativeChatProviders: normalizeNativeChatProviderChoices(
      'nativeChatProviders' in defaults ? defaults.nativeChatProviders : undefined
    )
  }
}
