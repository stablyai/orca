import type { ActivityMarks } from '../../../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentListPublication } from '../../../../../shared/agent-status/presentation/agent-list-status'
import {
  agentAttentionTurnAt,
  isWindowlessAgentCleared,
  isWindowlessAgentUnread
} from '../../../../../shared/agent-status/presentation/agent-turn-unread'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { sessionTabPaneKey } from '../../../../../shared/remote-runtime/session-graph/session-tab-pane-key'
import type { AgentListFallbackMarks } from '../../../client/agent-list-verdict-mirror'
import { withFallbackActivity } from '../../../workspaces/process-listing/runtime-worktree-agent-rows'

type SessionTab = RuntimeMobileSessionTabsResult['tabs'][number]

export type SessionTabUnreadRuntime = {
  readAgentListPublication?: () => AgentListPublication | null
  readAgentListFallbacks?: () => ReadonlyMap<string, AgentListFallbackMarks>
  readWindowlessMarks?: () => ActivityMarks | null
  readAgentStatusOfPanes?: (paneKeys: readonly string[]) => AgentStatusIpcPayload[]
}

const DEFAULT_SOURCE = { state: 'done' as const, stateStartedAt: 0 }
const tabAgentStatus = (tab: SessionTab) =>
  tab.type === 'terminal' ? (tab.agentStatus ?? undefined) : undefined

function unreadSortAtResolver(
  runtime: SessionTabUnreadRuntime,
  snapshot: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined
): ((tab: SessionTab) => number | null) | null {
  if (clientKind !== 'mobile') {
    return null
  }
  const publication = runtime.readAgentListPublication?.() ?? null
  if (publication) {
    const fallbacks = runtime.readAgentListFallbacks?.()
    let fallbackStatuses: Map<string, AgentStatusIpcPayload> | undefined
    return (tab) => {
      const paneKey = sessionTabPaneKey(tab)
      const raw = paneKey ? publication.verdicts[paneKey] : undefined
      if (!paneKey || !raw?.listed) {
        return null
      }
      const fallback = fallbacks?.get(paneKey)
      if (!fallback) {
        return raw.unread ? raw.sortAt : null
      }
      let source: Pick<AgentStatusIpcPayload, 'state' | 'stateStartedAt'> | undefined =
        tabAgentStatus(tab)
      if (!source && runtime.readAgentStatusOfPanes) {
        if (!fallbackStatuses) {
          const keys = snapshot.tabs.flatMap((t) => {
            const k = sessionTabPaneKey(t)
            return k && fallbacks?.has(k) ? [k] : []
          })
          fallbackStatuses = new Map(
            runtime.readAgentStatusOfPanes(keys).map((s) => [s.paneKey, s] as const)
          )
        }
        source = fallbackStatuses.get(paneKey)
      }
      const verdict = withFallbackActivity(raw, source ?? DEFAULT_SOURCE, fallback)
      return verdict.listed === true && verdict.unread ? verdict.sortAt : null
    }
  }
  const marks = runtime.readWindowlessMarks?.() ?? null
  const paneKeys = marks ? snapshot.tabs.flatMap((tab) => sessionTabPaneKey(tab) ?? []) : []
  if (!marks || paneKeys.length === 0) {
    return null
  }
  const statuses = runtime.readAgentStatusOfPanes
    ? new Map(runtime.readAgentStatusOfPanes(paneKeys).map((s) => [s.paneKey, s] as const))
    : null
  return (tab) => {
    const paneKey = sessionTabPaneKey(tab)
    const status = paneKey ? (statuses?.get(paneKey) ?? tabAgentStatus(tab)) : undefined
    if (
      !paneKey ||
      !status ||
      isWindowlessAgentCleared(status, marks, paneKey) ||
      !isWindowlessAgentUnread(status, marks, paneKey)
    ) {
      return null
    }
    const turnAt = agentAttentionTurnAt(status)
    return turnAt > 0 ? turnAt : status.stateStartedAt
  }
}

/** Resolves unread marks once so stream handlers can gate before projecting and reuse the resolved timestamps. */
export function resolveSessionTabUnread(
  runtime: SessionTabUnreadRuntime,
  snapshot: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined
): {
  unreadMarks: string
  apply: (target: RuntimeMobileSessionTabsResult) => RuntimeMobileSessionTabsResult
} {
  const resolve = unreadSortAtResolver(runtime, snapshot, clientKind)
  if (!resolve) {
    return { unreadMarks: '', apply: (target) => target }
  }
  const sortAtByTabId = new Map<string, number>()
  const marks: string[] = []
  for (const tab of snapshot.tabs) {
    const sortAt = resolve(tab)
    if (sortAt !== null) {
      sortAtByTabId.set(tab.id, sortAt)
      marks.push(`${tab.id}:${sortAt}`)
    }
  }
  return {
    unreadMarks: marks.join('\n'),
    apply: (target) => {
      if (sortAtByTabId.size === 0 || !target.tabs.some((tab) => sortAtByTabId.has(tab.id))) {
        return target
      }
      return {
        ...target,
        tabs: target.tabs.map((tab) => {
          const sortAt = sortAtByTabId.get(tab.id)
          return sortAt === undefined
            ? tab
            : { ...tab, unread: true as const, ...(sortAt > 0 ? { unreadAt: sortAt } : {}) }
        })
      }
    }
  }
}

/** Phones mark each tab whose agent the Agents list (or host marks when headless) holds unread. */
export function projectSessionTabUnreadForClient(
  runtime: SessionTabUnreadRuntime,
  snapshot: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined
): RuntimeMobileSessionTabsResult {
  return resolveSessionTabUnread(runtime, snapshot, clientKind).apply(snapshot)
}

const paneKeysBySnapshot = new WeakMap<RuntimeMobileSessionTabsResult, ReadonlySet<string>>()

/** Whether a frame shows any of these panes; verdict changes elsewhere cannot move its marks. */
export function sessionTabsShowAnyPane(
  snapshot: RuntimeMobileSessionTabsResult,
  paneKeys: ReadonlySet<string>
): boolean {
  let shown = paneKeysBySnapshot.get(snapshot)
  if (!shown) {
    shown = new Set(snapshot.tabs.flatMap((tab) => sessionTabPaneKey(tab) ?? []))
    paneKeysBySnapshot.set(snapshot, shown)
  }
  const [smaller, larger] = paneKeys.size <= shown.size ? [paneKeys, shown] : [shown, paneKeys]
  for (const paneKey of smaller) {
    if (larger.has(paneKey)) {
      return true
    }
  }
  return false
}
