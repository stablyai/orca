import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBotListsRead } from '@/lib/bot-lists-read'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import type { HostedEntry } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import {
  BOT_SHARED_HOST_SECTION_ID,
  deriveBotSidebarHostTabs,
  getBotHostGroupKey,
  resolveCanonicalBotHostId,
  resolveEffectiveBotVisibleHostIds
} from '#shared/bots/sidebar/bot-sidebar-host-grouping'
import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '#shared/execution-host/execution-host-registry'
import type { ExecutionHostRegistryEntry } from '#shared/execution-host/execution-host-registry-entry'
import type { VisibleWorkspaceHostIds } from '#shared/ui-chrome/ui-chrome-types'

type BotHostRegistryState = Partial<
  Pick<
    AppState,
    'repos' | 'settings' | 'sshTargetLabels' | 'sshConnectionStates' | 'runtimeEnvironments'
  >
>

function buildBotHostRegistry(
  state: BotHostRegistryState,
  statuses?: RuntimeStatuses
): ExecutionHostRegistryEntry[] {
  return buildExecutionHostRegistry({
    repos: state.repos ?? [],
    settings: state.settings,
    sshTargetLabels: state.sshTargetLabels,
    sshConnectionStates: state.sshConnectionStates,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeStatusByEnvironmentId: statuses
  })
}

function readHostedEntries(): HostedEntry[] {
  return [
    ...readBots().map((bot) => ({ kind: 'bot' as const, bot })),
    ...readBotGroups().map((group) => ({ kind: 'group' as const, group }))
  ]
}

/**
 * Resolves the effective Bots host filter identically to the sidebar hook so imperative reveal
 * consumers (Cmd+K, Reveal current) agree when a stale remote filter falls back to All hosts.
 */
export function readEffectiveBotsVisibleHostIds(args: {
  readonly state: BotHostRegistryState & Pick<Partial<AppState>, 'botsVisibleHostIds'>
  readonly statuses?: RuntimeStatuses
  readonly entries?: readonly HostedEntry[]
  readonly listsRead?: boolean
  readonly isShared?: (hostId: ExecutionHostId) => boolean
}): VisibleWorkspaceHostIds {
  const visibleHostIds = args.state.botsVisibleHostIds ?? null
  if (visibleHostIds === null) {
    return null
  }
  const isShared = args.isShared ?? isSharedBotHost
  const registry = buildBotHostRegistry(args.state, args.statuses)
  const availableHosts = deriveBotSidebarHostTabs({
    hosts: registry,
    entries: args.entries ?? readHostedEntries(),
    isShared
  })
  return resolveEffectiveBotVisibleHostIds(visibleHostIds, availableHosts, {
    listsRead: args.listsRead ?? readBotListsRead()
  })
}

/**
 * Resolves a sidebar row key (`<hostId>/<entryId>`) to the canonical collapsed-group key that
 * host grouping uses, unfolding merged SSH/managed-server sections cleanly on reveal.
 */
export function resolveBotHostSectionKeyForReveal(args: {
  readonly sidebarKey: string
  readonly state: BotHostRegistryState
  readonly statuses?: RuntimeStatuses
  readonly isShared?: (hostId: ExecutionHostId) => boolean
}): string | null {
  const hostSeparator = args.sidebarKey.indexOf('/')
  const rawHostId =
    hostSeparator > 0 ? normalizeExecutionHostId(args.sidebarKey.slice(0, hostSeparator)) : null
  if (!rawHostId) {
    return null
  }
  const isShared = args.isShared ?? isSharedBotHost
  if (isShared(rawHostId)) {
    return getBotHostGroupKey(BOT_SHARED_HOST_SECTION_ID)
  }
  const canonicalHostId = resolveCanonicalBotHostId(
    rawHostId,
    buildBotHostRegistry(args.state, args.statuses)
  )
  return getBotHostGroupKey(canonicalHostId)
}
