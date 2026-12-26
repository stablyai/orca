import { useMemo } from 'react'
import { useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query'
import {
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT,
  type HostRepoCatalog
} from '../../host-screen/catalog/host-list-queries'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import {
  hostQueryKey,
  type HostQueryParams,
  type HostQueryTarget
} from '../../query/host-query-key'
import { findFreshHostQuery, hostReadClient } from '../../query/host-read-client'
import { invalidateHostSettingsCache, readHostSettingsReply } from '../../query/host-settings-query'
import { useHostSettingsChangeSignal } from '../../query/settings-change-signal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isSyntheticWorkspaceRoute } from '../synthetic-workspace-route'
import type { NativeChatDefaultSettings } from '../../../../src/shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  normalizeAgentDefaultSurface,
  normalizeNativeChatProviderChoices
} from '../../../../src/shared/native-chat/settings/native-chat-providers'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  newTabSettingsRead,
  pinnedModelsOf,
  requestServerAgentPolicy,
  withServerAgentPolicy
} from './mobile-new-tab-settings-operations'
import {
  hostRefusesOtherRuntimeWorkspace,
  loadMobileDetectedAgents,
  MobileWorkspaceOnOtherRuntimeError,
  type MobileAgentLaunchContext,
  type MobileAgentRefresh
} from './mobile-new-tab-agent-loader'

type DetectionInput = {
  refusesOtherRuntime: boolean
  executionHostId?: ExecutionHostId
}

// Another runtime's workspace is an answer, not a failure: it replaces any agents listed before.
export type MobileDetectedAgents =
  | ({ kind: 'detected' } & Pick<MobileAgentLaunchContext, 'detectedAgents' | 'repo'>)
  | { kind: 'other-runtime' }

async function detectAgents(
  client: RpcClient,
  target: HostQueryTarget,
  input: DetectionInput,
  refresh?: MobileAgentRefresh,
  cachedRepos?: HostRepoCatalog['catalog']
): Promise<MobileDetectedAgents> {
  try {
    const detected = await loadMobileDetectedAgents({
      client,
      worktreeId: target.worktree ?? '',
      hostRefusesOtherRuntime: input.refusesOtherRuntime,
      executionHostId: input.executionHostId,
      refresh,
      cachedRepos
    })
    return { kind: 'detected', ...detected }
  } catch (error) {
    if (error instanceof MobileWorkspaceOnOtherRuntimeError) {
      return { kind: 'other-runtime' }
    }
    throw error
  }
}

// Installs rarely change, and desktop has no signal for them; launches read live instead.
export const detectedAgentsQuery = defineHostQuery({
  family: 'agents.detected',
  staleTime: 10 * 60_000,
  gcTime: 30 * 60_000,
  fetch: (client, target, input: DetectionInput) => detectAgents(client, target, input)
})

// Rewrites the cached list after the host re-reads its login-shell PATH, as desktop's refresh does.
// Not a query read: the query would keep the refresh as its fetch for later reconnects.
export async function refreshDetectedAgents(
  queryClient: QueryClient,
  host: { hostId: string; client: RpcClient },
  target: HostQueryTarget,
  input: DetectionInput,
  onRefreshSent: () => void
): Promise<void> {
  const queryKey = hostQueryKey(host.hostId, detectedAgentsQuery.family, target, input)
  await queryClient.cancelQueries({ queryKey, exact: true }, { silent: true })
  queryClient.setQueryData(
    queryKey,
    await detectAgents(hostReadClient(host.client), target, input, { onSent: onRefreshSent })
  )
}

const NO_INPUT = {}

// The launch reads the whole settings object, so any settingsChanged makes it stale.
const newTabSettingsQuery = defineHostQuery({
  family: 'settings.newTab',
  staleTime: 60_000,
  gcTime: 30 * 60_000,
  signal: { events: ['settingsChanged'] },
  fetch: async (client, _target, _input: typeof NO_INPUT) => {
    const [response, readServerPolicy] = await Promise.all([
      readHostSettingsReply(client),
      requestServerAgentPolicy(client)
    ])
    const readSettings = newTabSettingsRead.interpret(response)
    return { settings: withServerAgentPolicy(readSettings(), readServerPolicy()) }
  }
})

// A host without settingsChanged gets a reread on every sheet open; the cached ones paint meanwhile.
export function reloadNewTabSettings(
  queryClient: QueryClient,
  hostId: string,
  exec: HostQueryTarget['exec'],
  client?: RpcClient | null
): void {
  invalidateHostSettingsCache(client)
  void queryClient.invalidateQueries(
    { queryKey: hostQueryKey(hostId, newTabSettingsQuery.family, { exec }, NO_INPUT), exact: true },
    { cancelRefetch: false }
  )
}

function useNewTabSettings(
  host: { hostId: string; client: RpcClient | null },
  exec: HostQueryTarget['exec'],
  options: { enabled: boolean; subscribed?: boolean }
) {
  // The desktop's settings events don't cover a relayed server's agent preferences.
  const signalled =
    useHostSettingsChangeSignal(host.hostId, host.client) && !exec.startsWith('runtime:')
  const settings = useHostQuery(newTabSettingsQuery, host, { exec }, NO_INPUT, {
    ...options,
    staleTime: signalled ? Infinity : undefined
  })
  return { settings, signalled }
}

/** The models pinned for a chat's agent on the host that runs it, read as the model sheet opens. */
export function useMobilePinnedModels(
  chat:
    | {
        hostId: string
        client: RpcClient | null
        worktreeId: string
        agent: string | null
        connected: boolean
      }
    | null
    | undefined,
  selectedAgent: string | null,
  open: boolean
): readonly string[] | undefined {
  const { hostId = '', client = null, connected = false } = chat ?? {}
  // A teammate's shared chat would otherwise read this user's own computer.
  const shared = chat?.worktreeId.startsWith('shared:')
  const agent = shared ? undefined : (selectedAgent ?? chat?.agent)
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const enabled = open && connected && Boolean(agent)
  const { data } = useNewTabSettings({ hostId, client }, exec, { enabled }).settings
  return useMemo(() => (agent ? pinnedModelsOf(data?.settings, agent) : undefined), [agent, data])
}

type MobileAgentLaunchQueries = {
  detection: UseQueryResult<MobileDetectedAgents>
  settings: UseQueryResult<{ settings: unknown }>
  target: HostQueryTarget
  input: DetectionInput
  // The host tells this page when settings change, so a sheet open need not read them again.
  settingsSignalled: boolean
}

// One agent list per workspace and document, shared by the "+" sheet and the "Fix with" labels.
// `observeLoaded: false` stops observing once loaded, so a reconnect marks the list stale for the next open instead of re-reading it unseen.
export function useMobileAgentLaunchQueries(args: {
  hostId: string
  client: RpcClient | null
  worktreeId: string
  hostCapabilities: readonly string[] | null | undefined
  enabled: boolean
  observeLoaded?: boolean
}): MobileAgentLaunchQueries {
  const { hostId, client, worktreeId, observeLoaded = true } = args
  const queryClient = useQueryClient()
  const routeExec = useWorkspaceExecutionHost()
  const exec = routeExec ?? 'local'
  const refusesOtherRuntime = hostRefusesOtherRuntimeWorkspace(args.hostCapabilities)
  const target = useMemo(() => ({ exec, worktree: worktreeId }), [exec, worktreeId])
  const input = useMemo(
    () => ({ refusesOtherRuntime, ...(routeExec ? { executionHostId: routeExec } : {}) }),
    [refusesOtherRuntime, routeExec]
  )
  // Capabilities pick the detection path and key, so wait for the host's status rather than read twice.
  const statusPending = useOptionalHostProtocolGates()?.statusPending === true
  const enabled = args.enabled && worktreeId !== '' && !statusPending
  const observed = (family: string, queryTarget: HostQueryTarget, params: HostQueryParams) =>
    observeLoaded ||
    queryClient.getQueryData(hostQueryKey(hostId, family, queryTarget, params)) === undefined
  const detectionQuery = useMemo(
    () => ({
      ...detectedAgentsQuery,
      fetch: async (rc: RpcClient, qt: HostQueryTarget, qi: DetectionInput) => {
        // Folder and floating detection never uses the cached repo rows.
        if (!qt.worktree || isSyntheticWorkspaceRoute(qt.worktree)) {
          return detectAgents(rc, qt, qi)
        }
        const { entry, freshData } = findFreshHostQuery<HostRepoCatalog>(
          queryClient,
          hostQueryKey(hostId, hostRepoCatalogQuery.family, { exec: qt.exec }, NO_HOST_LIST_INPUT)
        )
        const repos =
          freshData?.catalog ??
          (entry?.state.fetchStatus === 'fetching'
            ? await entry.promise?.then(
                (r) => r?.catalog,
                () => undefined
              )
            : undefined)
        return detectAgents(rc, qt, qi, undefined, repos)
      }
    }),
    [queryClient, hostId]
  )
  const detection = useHostQuery(detectionQuery, { hostId, client }, target, input, {
    enabled,
    subscribed: observed(detectedAgentsQuery.family, target, input)
  })
  const { settings, signalled } = useNewTabSettings({ hostId, client }, exec, {
    enabled,
    subscribed: observed(newTabSettingsQuery.family, { exec }, NO_INPUT)
  })
  return { detection, settings, target, input, settingsSignalled: signalled }
}

export function agentLaunchContextOf({
  detection,
  settings
}: Pick<MobileAgentLaunchQueries, 'detection' | 'settings'>): MobileAgentLaunchContext | null {
  return detection.data?.kind === 'detected' && settings.data
    ? {
        settings: settings.data.settings,
        detectedAgents: detection.data.detectedAgents,
        repo: detection.data.repo
      }
    : null
}

/** Absent on hosts older than the field, which keep deciding each launch themselves. */
export function nativeChatDefaultsOf(
  settings: unknown
): NativeChatDefaultSettings | null | undefined {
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
