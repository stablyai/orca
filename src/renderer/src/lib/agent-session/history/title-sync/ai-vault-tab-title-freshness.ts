import {
  agentStatusEvidenceObservedAt,
  isAgentStatusFresh
} from '#shared/agent-status/contracts/agent-status-freshness'
import {
  AI_VAULT_ANTIGRAVITY_SESSION_TITLES_RUNTIME_CAPABILITY,
  AI_VAULT_GROK_SESSION_TITLES_RUNTIME_CAPABILITY,
  AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY
} from '#shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  isAiVaultTitleAgent,
  sameAiVaultSessionTitle,
  type AiVaultTitleAgent
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import type { AppState } from '@/store/types'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import { getTerminalTabOwnerWorktreeIds } from '@/store/terminals/ownership/terminal-tab-owner-index'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { AiVaultTitleRequest } from './ai-vault-tab-title-requests'
import { owningPaneId, titleKey } from './ai-vault-owning-pane-title'
import { collectAgentPaneConversations } from '../../identity/pane-agent-conversations'

export const TITLE_REFRESH_QUIET_MS = 2 * 60_000

/** True when no live agent is actively working and none changed status within `quietMs`. */
export function areAgentsQuietForTitleRefresh(
  statuses: AppState['agentStatusByPaneKey'],
  now: number,
  quietMs = TITLE_REFRESH_QUIET_MS
): boolean {
  for (const entry of statuses.values()) {
    if (
      entry.restoredUnconfirmed !== true &&
      ((entry.state === 'working' &&
        entry.workingMode !== 'monitoring' &&
        isAgentStatusFresh(entry, now)) ||
        now - agentStatusEvidenceObservedAt(entry) < quietMs)
    ) {
      return false
    }
  }
  return true
}

export function aiVaultTitleRequestKey(request: AiVaultTitleRequest): string {
  return `${request.tabId}\0${request.paneKey}\0${request.executionHostId}\0${request.agent}\0${request.providerSession.id}\0${request.providerSession.transcriptPath ?? ''}`
}

function runtimeHasCapability(
  statuses: RuntimeStatuses,
  environmentId: string,
  capability: string
): boolean {
  return Boolean(
    lastVerifiedRuntimeStatus(
      runtimeHostStatusEntry(statuses, environmentId)
    )?.capabilities?.includes(capability)
  )
}

export function supportsSessionTitleRefresh(
  statuses: RuntimeStatuses,
  request: AiVaultTitleRequest
): boolean {
  const host = request.executionHostId
  return (
    host === 'local' ||
    (host.startsWith('runtime:') &&
      runtimeHasCapability(
        statuses,
        host.slice(8),
        AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY
      ))
  )
}

const AGENT_SESSION_TITLE_CAPABILITIES: Partial<Record<AiVaultTitleAgent, string>> = {
  antigravity: AI_VAULT_ANTIGRAVITY_SESSION_TITLES_RUNTIME_CAPABILITY,
  grok: AI_VAULT_GROK_SESSION_TITLES_RUNTIME_CAPABILITY
}

const TITLE_REFRESH_CAPABILITIES = [
  AI_VAULT_SESSION_TITLE_REFRESH_RUNTIME_CAPABILITY,
  AI_VAULT_ANTIGRAVITY_SESSION_TITLES_RUNTIME_CAPABILITY,
  AI_VAULT_GROK_SESSION_TITLES_RUNTIME_CAPABILITY
] as const

/** Older paired hosts reject newer title agents in `aiVault.resolveSessionTitles`; skip until advertised. */
export function supportsAiVaultTitleRequest(
  statuses: RuntimeStatuses,
  request: AiVaultTitleRequest
): boolean {
  const capability = AGENT_SESSION_TITLE_CAPABILITIES[request.agent]
  if (!capability || request.executionHostId === 'local') {
    return true
  }
  return (
    request.executionHostId.startsWith('runtime:') &&
    runtimeHasCapability(statuses, request.executionHostId.slice(8), capability)
  )
}

/** Execution hosts whose title-refresh or agent support flipped. Host-status pings arrive constantly, so callers check this
 * before paying for a full tab/conversation catalog walk. */
export function changedTitleRefreshHosts(
  current: RuntimeStatuses,
  prior: RuntimeStatuses
): Set<string> {
  const changed = new Set<string>()
  if (current === prior) {
    return changed
  }
  for (const environmentId of new Set([...current.keys(), ...prior.keys()])) {
    if (
      current.get(environmentId) !== prior.get(environmentId) &&
      TITLE_REFRESH_CAPABILITIES.some(
        (capability) =>
          runtimeHasCapability(current, environmentId, capability) !==
          runtimeHasCapability(prior, environmentId, capability)
      )
    ) {
      changed.add(`runtime:${environmentId}`)
    }
  }
  return changed
}

type StoredTitle = TerminalTab['aiVaultTitle']

function storedTitleKey(worktreeId: string, tabId: string): string {
  return `${worktreeId}\0${tabId}`
}

/** Reads each request's saved title from its own workspace, visiting only the request workspaces' tabs. */
export function storedAiVaultTitles(
  state: AppState,
  requests: readonly AiVaultTitleRequest[]
): (request: AiVaultTitleRequest) => StoredTitle {
  const stored = new Map<string, StoredTitle>()
  for (const worktreeId of new Set(requests.map((request) => request.worktreeId))) {
    for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
      const key = storedTitleKey(worktreeId, tab.id)
      if (!stored.has(key)) {
        stored.set(key, tab.aiVaultTitle)
      }
    }
  }
  return (request) => stored.get(storedTitleKey(request.worktreeId, request.tabId))
}

const firstTabByIdCache = new WeakMap<readonly TerminalTab[], Map<string, TerminalTab>>()
const FIRST_TAB_MAP_THRESHOLD = 8

function firstTabInWorktree(
  tabsByWorktree: AppState['tabsByWorktree'],
  worktreeId: string,
  tabId: string
): TerminalTab | undefined {
  const tabs = Object.hasOwn(tabsByWorktree, worktreeId) ? tabsByWorktree[worktreeId] : undefined
  if (!tabs) {
    return undefined
  }
  if (tabs.length <= FIRST_TAB_MAP_THRESHOLD) {
    for (const tab of tabs) {
      if (tab.id === tabId) {
        return tab
      }
    }
    return undefined
  }
  let byId = firstTabByIdCache.get(tabs)
  if (!byId) {
    byId = new Map()
    for (const tab of tabs) {
      if (!byId.has(tab.id)) {
        byId.set(tab.id, tab)
      }
    }
    firstTabByIdCache.set(tabs, byId)
  }
  return byId.get(tabId)
}

/** True when any indexed request tab's saved AI Vault title changed between `previous` and `state`. */
export function storedAiVaultTitlesChanged(
  state: AppState,
  previous: AppState,
  byTabId: ReadonlyMap<string, AiVaultTitleRequest>
): boolean {
  if (state.tabsByWorktree === previous.tabsByWorktree || byTabId.size === 0) {
    return false
  }
  const changes = readTabMapChanges(state.tabsByWorktree, previous.tabsByWorktree)
  if (changes?.kind === 'addressed') {
    for (const tabId of changes.tabIds) {
      const request = byTabId.get(tabId)
      if (!request) {
        continue
      }
      const nextTab = firstTabInWorktree(state.tabsByWorktree, request.worktreeId, tabId)
      const prevTab = firstTabInWorktree(previous.tabsByWorktree, request.worktreeId, tabId)
      if (!sameAiVaultSessionTitle(nextTab?.aiVaultTitle, prevTab?.aiVaultTitle)) {
        return true
      }
    }
    return false
  }
  for (const [tabId, request] of byTabId) {
    const nextTab = firstTabInWorktree(state.tabsByWorktree, request.worktreeId, tabId)
    const prevTab = firstTabInWorktree(previous.tabsByWorktree, request.worktreeId, tabId)
    if (!sameAiVaultSessionTitle(nextTab?.aiVaultTitle, prevTab?.aiVaultTitle)) {
      return true
    }
  }
  return false
}

export function titleRefreshInterval(
  statuses: RuntimeStatuses,
  request: AiVaultTitleRequest,
  stored: StoredTitle
): number {
  const missing =
    stored?.agent !== request.agent ||
    stored.sessionId !== request.providerSession.id ||
    !stored.title.trim()
  return missing || supportsSessionTitleRefresh(statuses, request) ? 20_000 : 5 * 60_000
}

function changedPaneTitleTabIds(state: AppState, previous: AppState): Iterable<string> {
  const current = state.runtimePaneTitlesByTabId ?? {}
  const prior = previous.runtimePaneTitlesByTabId ?? {}
  const changes = readRecordChanges(current, prior)
  if (!changes) {
    return []
  }
  if (changes.kind === 'addressed') {
    return changes.keys
  }
  return new Set(
    [...Object.keys(current), ...Object.keys(prior)].filter(
      (tabId) => current[tabId] !== prior[tabId]
    )
  )
}

function owningPaneTitleChanged(
  state: AppState,
  previous: AppState,
  tabId: string,
  worktreeId: string,
  request: AiVaultTitleRequest
): boolean {
  const paneId = owningPaneId(tabId, worktreeId, request)
  if (paneId === null) {
    return false
  }
  const current = state.runtimePaneTitlesByTabId?.[tabId]?.[paneId] ?? ''
  const old = previous.runtimePaneTitlesByTabId?.[tabId]?.[paneId] ?? ''
  return titleKey(current) !== titleKey(old)
}

/** Request keys whose owning pane title changed; a set, so neither order nor duplicate owners matter. */
export function changedOwningPaneTitleRequests(
  state: AppState,
  previous: AppState,
  statuses: RuntimeStatuses,
  requestsByTabId?: ReadonlyMap<string, AiVaultTitleRequest>
): Set<string> {
  const changed = new Set<string>()
  // Only the retitled tabs' owners are read, so a title costs O(changed tabs), not O(all tabs).
  for (const tabId of changedPaneTitleTabIds(state, previous)) {
    const ownerIds = getTerminalTabOwnerWorktreeIds(state.tabsByWorktree, tabId)
    let firstOwner: string | undefined
    let multipleOwners = false
    for (const id of ownerIds) {
      if (firstOwner === undefined) {
        firstOwner = id
      } else {
        multipleOwners = true
        break
      }
    }
    if (firstOwner === undefined) {
      continue
    }
    if (!multipleOwners && requestsByTabId !== undefined) {
      const request = requestsByTabId.get(tabId)
      if (
        request &&
        request.worktreeId === firstOwner &&
        request.refresh &&
        supportsSessionTitleRefresh(statuses, request) &&
        owningPaneTitleChanged(state, previous, tabId, firstOwner, request)
      ) {
        changed.add(aiVaultTitleRequestKey(request))
      }
      continue
    }
    for (const worktreeId of ownerIds) {
      const request = collectAgentPaneConversations(state, isAiVaultTitleAgent, {
        tab: { worktreeId, tabId },
        skipHostNamedTabs: true
      })[0]
      if (
        request?.refresh &&
        supportsSessionTitleRefresh(statuses, request) &&
        owningPaneTitleChanged(state, previous, tabId, worktreeId, request)
      ) {
        changed.add(aiVaultTitleRequestKey(request))
      }
    }
  }
  return changed
}
