import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { readBotFolders } from '@/components/bots/folders/bot-folder-storage'
import { getHostKeyedBotSidebarEntries } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { hydrateBotPins, isBotPin } from '@/components/bots/sidebar/ordering/bot-pins'
import { readBotHostIds, readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBotListsRead } from '@/lib/bot-lists-read'
import { withKeptBotHomes } from '@/lib/bots/hosts/bot-host-kept-homes'
import {
  isSecondarySidebarWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-identity'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botSidebarHostShown, type HostedEntry } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import {
  BOT_SHARED_HOST_SECTION_ID,
  deriveBotSidebarHostTabs,
  getBotHostGroupKey,
  resolveBotSidebarHostPresentation,
  resolveCanonicalBotHostId,
  resolveEffectiveBotVisibleHostIds
} from '#shared/bots/sidebar/bot-sidebar-host-grouping'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '#shared/bots/sidebar/bot-sidebar-view'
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
    | 'repos'
    | 'settings'
    | 'sshTargetLabels'
    | 'sshConnectionStates'
    | 'runtimeEnvironments'
    | 'folderWorkspaces'
    | 'botsVisibleHostIds'
    | 'botSidebarView'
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

function resolveHostedEntries(
  state: BotHostRegistryState,
  bots: readonly Bot[] = readBots(),
  groups: readonly BotGroup[] = readBotGroups()
): readonly (HostedEntry & { readonly id: string })[] {
  if (bots.length === 0 && groups.length === 0) {
    return []
  }
  const workspaces = withKeptBotHomes(selectFolderWorkspaces(state) ?? [], readBotHostIds(), bots)
  return getHostKeyedBotSidebarEntries(bots, groups, workspaces)
}

/**
 * Resolves the effective Bots host filter identically to the sidebar hook (using resolved homes)
 * so imperative reveal consumers (Cmd+K, Reveal current) agree when a stale filter falls back to All.
 */
export function readEffectiveBotsVisibleHostIds(args: {
  readonly state: BotHostRegistryState
  readonly statuses?: RuntimeStatuses
  readonly bots?: readonly Bot[]
  readonly groups?: readonly BotGroup[]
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
  const entries = args.entries ?? resolveHostedEntries(args.state, args.bots, args.groups)
  const availableHosts = deriveBotSidebarHostTabs({
    hosts: registry,
    entries,
    isShared
  })
  return resolveEffectiveBotVisibleHostIds(visibleHostIds, availableHosts, {
    listsRead: args.listsRead ?? readBotListsRead()
  })
}

/**
 * Resolves a sidebar row key (`<hostId>/<entryId>`) to its canonical host-section collapse key
 * only when host grouping currently renders that loose row inside a host section (skipping pinned,
 * foldered, scoped-window, and flat-sorted rows so reveal never mutates unrelated fold state).
 */
export function resolveBotHostSectionKeyForReveal(args: {
  readonly sidebarKey: string
  readonly state: BotHostRegistryState
  readonly statuses?: RuntimeStatuses
  readonly bots?: readonly Bot[]
  readonly groups?: readonly BotGroup[]
  readonly entries?: readonly (HostedEntry & { readonly id: string })[]
  readonly listsRead?: boolean
  readonly isScopedWindow?: boolean
  readonly isShared?: (hostId: ExecutionHostId) => boolean
}): string | null {
  const hostSeparator = args.sidebarKey.indexOf('/')
  const rawHostId =
    hostSeparator > 0 ? normalizeExecutionHostId(args.sidebarKey.slice(0, hostSeparator)) : null
  if (!rawHostId) {
    return null
  }
  hydrateBotPins()
  if (isBotPin(args.sidebarKey)) {
    return null
  }
  if (readBotFolders().some((folder) => folder.keys.includes(args.sidebarKey))) {
    return null
  }
  const isScopedWindow =
    args.isScopedWindow ??
    (isPairedWebClientWindow() || isSecondarySidebarWindow() || isTabWindow())
  if (isScopedWindow) {
    return null
  }
  const isShared = args.isShared ?? isSharedBotHost
  const registry = buildBotHostRegistry(args.state, args.statuses)
  const entries = args.entries ?? resolveHostedEntries(args.state, args.bots, args.groups)
  if (!entries.some((entry) => entry.id === args.sidebarKey)) {
    return null
  }
  const availableHosts = deriveBotSidebarHostTabs({
    hosts: registry,
    entries,
    isShared
  })
  const effectiveVisibleHostIds = resolveEffectiveBotVisibleHostIds(
    args.state.botsVisibleHostIds ?? null,
    availableHosts,
    { listsRead: args.listsRead ?? readBotListsRead() }
  )
  const presentation = resolveBotSidebarHostPresentation({
    availableHosts,
    effectiveVisibleHostIds,
    sortBy: args.state.botSidebarView?.sortBy ?? DEFAULT_BOT_SIDEBAR_VIEW.sortBy,
    isSearching: false,
    isScopedWindow
  })
  if (
    !presentation.groupByHost ||
    !botSidebarHostShown(rawHostId, effectiveVisibleHostIds, isShared)
  ) {
    return null
  }
  if (isShared(rawHostId)) {
    return getBotHostGroupKey(BOT_SHARED_HOST_SECTION_ID)
  }
  const canonicalHostId = resolveCanonicalBotHostId(rawHostId, registry)
  return getBotHostGroupKey(canonicalHostId)
}
