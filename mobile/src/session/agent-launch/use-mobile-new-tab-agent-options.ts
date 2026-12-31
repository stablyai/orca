import { useCallback, useEffect, useMemo, useState } from 'react'
import { hashKey, useQueryClient } from '@tanstack/react-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { hostConnectionEpoch } from '../../query/host-status-query'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { hostQueryKey } from '../../query/host-query-key'
import {
  detectedAgentsQuery,
  nativeChatDefaultsOf,
  refreshDetectedAgents,
  reloadNewTabSettings,
  useMobileAgentLaunchQueries,
  type MobileDetectedAgents
} from './mobile-agent-launch-queries'
import { useMobileNewTabChatAvailability } from './mobile-workspace-chat-availability-query'
import { newTabAgentOptionsFrom } from './mobile-new-tab-agent-loader'
import {
  buildMobileCustomChatAgentOptions,
  type MobileNewTabAgentOption
} from './mobile-new-tab-agent-options'
import type { MobileNewTabAgentLoadState } from './mobile-agent-load-state'
import type { AgentSessionRegisteredAgent } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { AgentLaunchSurface } from '#shared/agent-launch/contracts/agent-launch-surface'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useMobileRegisteredAgentsState } from '../native-chat/agent-session/use-mobile-registered-agent'
import { useSerializedStoredState } from '../../storage/use-serialized-stored-state'
import { loadNewAgentSurface, saveNewAgentSurface } from '../../storage/session-view-preferences'
import { resolveNewTabAgentSurfaces } from './new-tab-agent-surface'

// A login-shell refresh resets shared desktop state, so it runs once per workspace per connection.
const refreshedTargets = new WeakMap<RpcClient, { epoch: string; targets: Set<string> }>()

function refreshedThisConnection(client: RpcClient): Set<string> {
  const epoch = hostConnectionEpoch(client)
  let entry = refreshedTargets.get(client)
  if (entry?.epoch !== epoch) {
    entry = { epoch, targets: new Set() }
    refreshedTargets.set(client, entry)
  }
  return entry.targets
}

const NO_OPTIONS: MobileNewTabAgentOption[] = []

function buildListedMobileNewTabAgents(args: {
  settings: unknown
  detectedAgents: unknown[]
  availableChatAgents: readonly string[] | undefined
  registered: readonly AgentSessionRegisteredAgent[] | undefined
  includeCustomChat: boolean
}): MobileNewTabAgentOption[] {
  // Host availability also includes chat programs without a terminal launcher, such as dsh alone.
  const cli = new Set(args.detectedAgents)
  const ids = args.availableChatAgents
    ? [...args.detectedAgents, ...args.availableChatAgents]
    : args.detectedAgents
  const builtIn = newTabAgentOptionsFrom(args.settings, ids).map((option) =>
    cli.has(option.agent) ? option : { ...option, chatOnly: true, nativeChatDefault: true }
  )
  const custom = args.includeCustomChat
    ? buildMobileCustomChatAgentOptions(args.availableChatAgents, args.registered)
    : []
  return custom.length > 0 ? [...builtIn, ...custom] : builtIn
}

function isWaitingForCustomAgentRegistry(args: {
  includeCustomChat: boolean
  structuredHost: boolean
  open: boolean
  registered: readonly AgentSessionRegisteredAgent[] | undefined
  registeredFailed: boolean
  availableChatAgents: readonly string[] | undefined
}): boolean {
  return (
    args.includeCustomChat &&
    args.structuredHost &&
    args.open &&
    args.registered === undefined &&
    !args.registeredFailed &&
    args.availableChatAgents?.some((id) => !isTuiAgent(id)) === true
  )
}

/** The New Tab sheet's Chat or CLI switch; null where the host can't take a pick. */
export type NewTabAgentSurfaceChoice = {
  selected: AgentLaunchSurface | undefined
  onSelect: (surface: AgentLaunchSurface) => void
}

// Loads with the session (`prefetch`) so the first "+" tap lists agents at once.
export function useMobileNewTabAgentOptions(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[] | null | undefined
  worktreeId: string
  allowChatOnly?: boolean
  /** Include host-registered custom ACP chat agents (started via agentSession.create). */
  allowCustomChatAgents?: boolean
  open: boolean
  prefetch: boolean
}): {
  loadState: MobileNewTabAgentLoadState
  options: MobileNewTabAgentOption[]
  surfaceChoice: NewTabAgentSurfaceChoice | null
} {
  const { client, connState, hostId, open } = args
  const queryClient = useQueryClient()
  const connected = client !== null && connState === 'connected'
  const { detection, settings, target, input, settingsSignalled } = useMobileAgentLaunchQueries({
    hostId,
    client,
    worktreeId: args.worktreeId,
    hostCapabilities: args.hostCapabilities,
    enabled: connected && (open || args.prefetch),
    observeLoaded: open
  })
  // A list this mount did not load may predate an install into a new PATH directory.
  const [mountedAt] = useState(Date.now)
  const [refreshingCount, setRefreshingCount] = useState(0)
  const detectionQueryKey = useMemo(
    () => hostQueryKey(hostId, detectedAgentsQuery.family, target, input),
    [hostId, input, target]
  )

  useEffect(() => {
    if (!open || !client || connState !== 'connected') {
      return
    }
    if (!settingsSignalled) {
      reloadNewTabSettings(queryClient, hostId, target.exec, client)
    }
    const cached = queryClient.getQueryState<MobileDetectedAgents>(detectionQueryKey)
    const refreshed = refreshedThisConnection(client)
    const targetKey = hashKey(detectionQueryKey)
    const reread = () =>
      void queryClient.invalidateQueries(
        { queryKey: detectionQueryKey, exact: true },
        { cancelRefetch: false }
      )
    if (cached?.data?.kind !== 'detected') {
      // No list yet, a failed read or another runtime's answer: every open asks again.
      reread()
      return
    }
    if (cached.dataUpdatedAt >= mountedAt) {
      return
    }
    if (cached.data.detectedAgents.length === 0) {
      // As on desktop, an empty list retries through the normal probe rather than a login-shell refresh.
      reread()
      return
    }
    if (refreshed.has(targetKey)) {
      return
    }
    // Claimed now so a reopen does not send a second refresh; the desktop finishes one even if this sheet closes.
    refreshed.add(targetKey)
    let sent = false
    setRefreshingCount((count) => count + 1)
    void refreshDetectedAgents(queryClient, { hostId, client }, target, input, () => {
      sent = true
    })
      .catch(() => {
        // A failed refresh keeps the agents already listed; one that failed before sending may run again.
        if (!sent) {
          refreshed.delete(targetKey)
        }
      })
      .finally(() => {
        setRefreshingCount((count) => Math.max(0, count - 1))
      })
  }, [
    client,
    connState,
    detectionQueryKey,
    hostId,
    input,
    mountedAt,
    open,
    queryClient,
    settingsSignalled,
    target
  ])

  const detected = detection.data
  const loadState: MobileNewTabAgentLoadState = !connected
    ? 'idle'
    : detected?.kind === 'other-runtime'
      ? 'other-runtime'
      : detected && settings.data
        ? 'loaded'
        : detection.isError || settings.isError
          ? 'error'
          : 'loading'
  // The host runs an agent as a chat only when its agents list has it.
  const structuredHost =
    args.hostCapabilities?.includes(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY) === true
  const wakeRelayedHost = useCallback(() => {
    void queryClient.invalidateQueries(
      { queryKey: detectionQueryKey, exact: true },
      { cancelRefetch: false }
    )
  }, [detectionQueryKey, queryClient])
  const detectionNeedsRefresh =
    detected?.kind === 'detected' &&
    detection.dataUpdatedAt < mountedAt &&
    (detected.detectedAgents.length === 0 ||
      client === null ||
      !refreshedThisConnection(client).has(hashKey(detectionQueryKey)))
  const detectionSettled =
    detected?.kind === 'detected' &&
    !detection.isFetching &&
    refreshingCount === 0 &&
    !detectionNeedsRefresh
  const { availableChatAgents, waiting: waitingForChatAvailability } =
    useMobileNewTabChatAvailability({
      client,
      connected,
      open,
      hostId,
      hostCapabilities: args.hostCapabilities,
      structuredHost,
      allowChatOnly: args.allowChatOnly !== false,
      worktreeId: args.worktreeId,
      target,
      detectedReady: detected?.kind === 'detected',
      detectionSettled,
      detectedRepo: detected?.kind === 'detected' ? detected.repo : null,
      detectionError: detection.isError,
      settingsData: settings.data?.settings,
      hasSettings: Boolean(settings.data),
      onWakeRelayedHost: wakeRelayedHost
    })
  const includeCustomChat = Boolean(args.allowCustomChatAgents && args.allowChatOnly !== false)
  const registeredState = useMobileRegisteredAgentsState(
    client,
    connected && structuredHost && open,
    { refreshOnReopen: includeCustomChat }
  )
  const registered = registeredState.rows
  const listed = useMemo(
    () =>
      loadState === 'loaded' && detected?.kind === 'detected'
        ? buildListedMobileNewTabAgents({
            settings: settings.data?.settings,
            detectedAgents: detected.detectedAgents,
            availableChatAgents,
            registered,
            includeCustomChat
          })
        : NO_OPTIONS,
    [availableChatAgents, detected, includeCustomChat, loadState, registered, settings.data]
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
  // Every sheet open re-reads it: another mounted session may have saved a newer pick.
  useEffect(() => {
    if (open) {
      refresh()
    }
  }, [open, refresh])
  const hostDefaults = useMemo(() => nativeChatDefaultsOf(settings.data?.settings), [settings.data])
  const surfaces = useMemo(
    () =>
      structuredHost
        ? resolveNewTabAgentSurfaces({
            agents: listed
              .filter((option) => !option.chatOnly)
              .map((option) => option.agent)
              .filter(isTuiAgent),
            chatAgents: registered && new Set(registered.map((row) => row.agent)),
            picked: picked.value,
            hostDefaults
          })
        : null,
    [hostDefaults, listed, picked.value, registered, structuredHost]
  )
  const options = useMemo(
    () =>
      surfaces
        ? listed.map((option) =>
            option.chatOnly || !isTuiAgent(option.agent)
              ? option
              : {
                  ...option,
                  cliOnly: !surfaces.canChat(option.agent),
                  nativeChatDefault: surfaces.nativeChatDefaultFor(option.agent),
                  terminalView: picked.value === 'terminal'
                }
          )
        : listed,
    [listed, picked.value, surfaces]
  )
  const onSelect = useCallback(
    (surface: AgentLaunchSurface) => {
      setValue(surface)
      persist(surface)
    },
    [persist, setValue]
  )
  const surfaceChoice = useMemo(
    () => (surfaces ? { selected: surfaces.selected, onSelect } : null),
    [onSelect, surfaces]
  )
  const waitingForAvailability =
    loadState === 'loaded' &&
    options.length === 0 &&
    (waitingForChatAvailability ||
      isWaitingForCustomAgentRegistry({
        includeCustomChat,
        structuredHost,
        open,
        registered,
        registeredFailed: registeredState.failed,
        availableChatAgents
      }))
  return { loadState: waitingForAvailability ? 'loading' : loadState, options, surfaceChoice }
}
