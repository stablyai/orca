import { hashKey, replaceEqualDeep, type QueryClient } from '@tanstack/react-query'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { askableRead } from '../../query/askable-reads'
import { defineHostQuery, prefetchHostQuery, readHostQueryLive } from '../../query/host-query'
import { hostQueryKey, type HostQueryParams } from '../../query/host-query-key'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import { failedWithConnection } from '../../transport/rpc/lost-reply'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { keepUnreadRows } from '../task-list/keep-unread-rows'
import { setScreenReadAhead } from '../../query/screen-read-ahead'
import { settingsRead } from '../../settings/mobile-settings-read-operations'
import {
  readJiraConnectionProbeReply,
  type MobileJiraConnection
} from '../providers/jira/jira-mobile-connection'
import { jiraConnectionStatusProbe } from '../providers/jira/mobile-jira-operations'
import {
  taskLinearStatusRead,
  taskPreflightRead,
  taskUiStateRead
} from './mobile-task-runtime-operations'
import type { RuntimeTaskSettings, TaskResumeState } from '../mobile-tasks-view-state-types'
import type {
  GitHubIssueSourceError,
  GitHubIssueSourceFallback
} from '../hosted-review/github-work-item-source-errors'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubRepoSources } from '../mobile-tasks-provider-detail-types'
import type { ProviderLoadActionsModel } from '../task-list/use-mobile-tasks-provider-load-actions'
import {
  NO_TASK_INPUT as NO_INPUT,
  TASKS_TARGET,
  taskCacheParams,
  taskHydrationStorage,
  taskJiraStatusStorage,
  taskListStorage,
  taskStreamStorage
} from './task-query-storage'

type LinearStatusWorkspaceFields = {
  selectedWorkspaceId?: string | null
  activeWorkspaceId?: string | null
  workspaces?: readonly { id: string }[]
}

export function resolveLinearStatusWorkspaceId(
  status: LinearStatusWorkspaceFields | null | undefined
): string | null {
  return (
    status?.selectedWorkspaceId ?? status?.activeWorkspaceId ?? status?.workspaces?.[0]?.id ?? null
  )
}

// What the Tasks screen opens on: settings, resume state and provider availability, read in one batch.
export type TaskHydration = {
  settings: RuntimeTaskSettings
  ui: { taskResumeState?: TaskResumeState; trustedOrcaHooks?: PersistedTrustedOrcaHooks } | null
  /** Only when the computer says so; not stored, and older computers leave it out. */
  ghMissing?: boolean
  glabInstalled: boolean
  linearConnected: boolean
  linearWorkspaceId?: string | null
  /** Still connected, but the saved login is refused or unreadable. */
  linearNeedsReconnect?: boolean
  /** The teams its Linear lists were read for, which name those lists before the teams are read again. */
  linearTeamIds?: string[]
}

export const taskHydrationQuery = defineHostQuery<typeof NO_INPUT, TaskHydration>({
  ...taskHydrationStorage,
  // Keep raw Promise.all fail-fast behavior; an all-settled interpretation barrier would wait and could change error precedence.
  fetch: async (client) => {
    const [settingsReply, uiReply, preflightReply, linearReply] = await Promise.all([
      settingsRead.request(client),
      taskUiStateRead.request(client),
      taskPreflightRead.request(client),
      taskLinearStatusRead.request(client)
    ])
    const settings = settingsRead.interpret(settingsReply)
    const ui = taskUiStateRead.interpret(uiReply)
    const preflight = taskPreflightRead.interpret(preflightReply)
    const linear = taskLinearStatusRead.interpret(linearReply)
    const linearConnected = linear.accepted && linear.value?.connected === true
    const linearWorkspaceId = linearConnected ? resolveLinearStatusWorkspaceId(linear.value) : null
    return {
      settings: settings.accepted
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
          ((settings.value ?? {}) as RuntimeTaskSettings)
        : {},
      ui: ui.accepted
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema checks the `{ ui }` container and leaves both members `unknown`, because each is forwarded whole and re-read field by field with its own defaults downstream.
          ((ui.value as TaskHydration['ui'] | undefined) ?? null)
        : null,
      ghMissing: preflight.accepted && preflight.value?.gh?.installed === false,
      glabInstalled: preflight.accepted && preflight.value?.glab?.installed === true,
      linearConnected,
      linearWorkspaceId,
      linearNeedsReconnect: linearConnected && Boolean(linear.value?.credentialError)
    }
  },
  keepCached: (read, kept) =>
    kept?.linearTeamIds && kept.linearWorkspaceId === read.linearWorkspaceId
      ? { ...read, linearTeamIds: kept.linearTeamIds }
      : read,
  gcTime: 10 * 60_000,
  retry: false
})

// Jira is advisory: its own read, so it never holds up the other providers.
const taskJiraStatusQuery = defineHostQuery<typeof NO_INPUT, MobileJiraConnection>({
  ...taskJiraStatusStorage,
  fetch: (client) =>
    jiraConnectionStatusProbe
      .request(client)
      .catch(() => null)
      .then(readJiraConnectionProbeReply),
  gcTime: 10 * 60_000,
  retry: false
})

/** The hydration and Jira status last read for the host; `stored` when it is an earlier launch's copy, which only draws the view. */
export function readKeptTaskHydration(
  queryClient: QueryClient,
  hostId: string
): { hydration?: TaskHydration; jira?: MobileJiraConnection; stored: boolean } {
  const hydrationKey = hostQueryKey(hostId, taskHydrationQuery.family, TASKS_TARGET, NO_INPUT)
  return {
    hydration: queryClient.getQueryData(hydrationKey),
    jira: queryClient.getQueryData(
      hostQueryKey(hostId, taskJiraStatusQuery.family, TASKS_TARGET, NO_INPUT)
    ),
    stored: holdsRestoredHostQueryData(queryClient, hashKey(hydrationKey))
  }
}

// The connection each computer's read ahead went out on, by when it connected.
const aheadConnections = new Map<string, number | null>()

setScreenReadAhead('tasks', async (queryClient, host) => {
  aheadConnections.set(host.hostId, host.client.getLastConnectedAt())
  await prefetchHostQuery(queryClient, taskHydrationQuery, host, TASKS_TARGET, NO_INPUT)
  await prefetchHostQuery(queryClient, taskJiraStatusQuery, host, TASKS_TARGET, NO_INPUT)
})

type LinearReconnectMark = Pick<TaskHydration, 'linearNeedsReconnect'>

const liveReconnectMarks = new WeakMap<QueryClient, Map<string, LinearReconnectMark>>()

export async function readTaskHydration(
  queryClient: QueryClient,
  hostId: string,
  client: RpcClient
): Promise<TaskHydration> {
  const isAhead = aheadConnections.get(hostId) === client.getLastConnectedAt()
  aheadConnections.delete(hostId)
  const markBefore = liveReconnectMarks.get(queryClient)?.get(hostId)
  const hydration = await readHostQueryLive(
    queryClient,
    taskHydrationQuery,
    { hostId, client },
    TASKS_TARGET,
    NO_INPUT,
    // Each connection reads its own; unless it was sent ahead on this one, a read still out belongs to the previous one.
    { replace: !isAhead }
  )
  const mark = liveReconnectMarks.get(queryClient)?.get(hostId)
  if (!mark || mark === markBefore) {
    return hydration
  }
  // An account read that landed meanwhile is newer than this batch.
  queryClient.setQueryData<TaskHydration>(
    hostQueryKey(hostId, taskHydrationQuery.family, TASKS_TARGET, NO_INPUT),
    (kept) => kept && replaceEqualDeep(kept, { ...kept, ...mark })
  )
  return { ...hydration, ...mark }
}

export function readTaskJiraStatus(queryClient: QueryClient, hostId: string, client: RpcClient) {
  return readHostQueryLive(
    queryClient,
    taskJiraStatusQuery,
    { hostId, client },
    TASKS_TARGET,
    NO_INPUT,
    { replace: true }
  )
}

/** Keeps the kept Jira status in step with a refresh, so a reconnect does not open on an older one. */
export function keepTaskJiraStatus(
  queryClient: QueryClient,
  hostId: string,
  connection: MobileJiraConnection
): void {
  queryClient.setQueryData<MobileJiraConnection>(
    hostQueryKey(hostId, taskJiraStatusQuery.family, TASKS_TARGET, NO_INPUT),
    (kept) => kept && replaceEqualDeep(kept, connection)
  )
}

const hydrationWrites = new WeakMap<QueryClient, Map<string, number>>()

/** Local edits since the screen last read its hydration; a read that overlapped one must not be applied. */
export function taskHydrationWrites(queryClient: QueryClient, hostId: string): number {
  return hydrationWrites.get(queryClient)?.get(hostId) ?? 0
}

/** Keeps the kept hydration in step with this phone's own settings and resume writes, so a revisit opens where it left. */
export function patchTaskHydration(
  queryClient: QueryClient,
  hostId: string,
  patch: (hydration: TaskHydration) => TaskHydration
): void {
  const writes = hydrationWrites.get(queryClient) ?? new Map<string, number>()
  hydrationWrites.set(queryClient, writes)
  writes.set(hostId, (writes.get(hostId) ?? 0) + 1)
  queryClient.setQueryData<TaskHydration>(
    hostQueryKey(hostId, taskHydrationQuery.family, TASKS_TARGET, NO_INPUT),
    (kept) => kept && patch(kept)
  )
}

/** Keeps the cached hydration's Linear account and its teams in sync with live reads without bumping write guards. */
export function syncTaskHydrationLinear(
  queryClient: QueryClient,
  hostId: string,
  linear: Pick<TaskHydration, 'linearWorkspaceId' | 'linearTeamIds' | 'linearNeedsReconnect'>
): void {
  if (linear.linearNeedsReconnect !== undefined) {
    const marks = liveReconnectMarks.get(queryClient) ?? new Map<string, LinearReconnectMark>()
    liveReconnectMarks.set(queryClient, marks)
    marks.set(hostId, { linearNeedsReconnect: linear.linearNeedsReconnect })
  }
  queryClient.setQueryData<TaskHydration>(
    hostQueryKey(hostId, taskHydrationQuery.family, TASKS_TARGET, NO_INPUT),
    (kept) => {
      const sameTeams = linear.linearWorkspaceId === kept?.linearWorkspaceId
      const linearTeamIds = linear.linearTeamIds ?? (sameTeams ? kept?.linearTeamIds : undefined)
      return kept && replaceEqualDeep(kept, { ...kept, ...linear, linearTeamIds })
    }
  )
}

export type GitHubStreamPagination = {
  /** Per-repo fetch width used for page 1; later pages keep this width so offsets stay aligned. */
  perRepoLimit: number
  /** Next 0-indexed taskPage to load for each repo whose last loaded page was full. */
  nextPageByRepo: Record<string, number>
}

/** A repo a read got no rows from, or none of one type. */
export type UnreadRepo = { repoId: string; type?: 'issue' | 'pr' | 'mr' }

// The list a filter showed last, so going back to that filter paints it at once.
export type TaskListSnapshot = (
  | { items: TaskItem[]; github?: undefined }
  // First GitHub page's banners and page count, so restored rows page and warn as they did.
  | {
      items: Extract<TaskItem, { provider: 'github' }>[]
      github: {
        sources: Record<string, GitHubRepoSources>
        sourceErrors: GitHubIssueSourceError[]
        sourceFallbacks: GitHubIssueSourceFallback[]
        countedTotalPages: number | null
      }
    }
) & {
  // Some repos failed to read; shown with the rows.
  notice?: string
  // What those were; the list keeps the rows it had from them.
  unread?: UnreadRepo[]
  // Repos already missing rows on GitHub's first page; later pages do not wait for them.
  incompleteRepoIds?: string[]
  // Next page to load per repo for paginated streams; stripped on disk persist.
  pagination?: GitHubStreamPagination
}

// Read by the Tasks loader with its own inputs (repos, routed client); a superseded read stops at the next repo.
export const taskListQuery = defineHostQuery<HostQueryParams, TaskListSnapshot>({
  ...taskListStorage,
  gcTime: 10 * 60_000,
  retry: false
})

export const taskStreamQuery = defineHostQuery<HostQueryParams, TaskListSnapshot>({
  ...taskStreamStorage,
  gcTime: 10 * 60_000,
  retry: false
})

export function readTaskList(
  queryClient: QueryClient,
  host: { hostId: string; client: RpcClient },
  params: HostQueryParams,
  read: (signal: AbortSignal) => Promise<TaskListSnapshot>,
  query = taskListQuery
): Promise<TaskListSnapshot> {
  const input = taskCacheParams(params)
  return readHostQueryLive(queryClient, query, host, TASKS_TARGET, input, {
    replace: true,
    read: async (signal) => {
      const snapshot = await askableRead(() => read(signal))
      if (!snapshot.unread?.length) {
        return snapshot
      }
      // Cut short, not refused: the whole list is read again once the computer is back.
      if (await failedWithConnection(host.client)) {
        throw new Error('Connection lost')
      }
      return keepUnreadRows(
        snapshot,
        queryClient.getQueryData(hostQueryKey(host.hostId, query.family, TASKS_TARGET, input))
      )
    }
  })
}

type TaskListInput = Pick<
  ProviderLoadActionsModel,
  | 'appliedQuery'
  | 'githubKind'
  | 'githubMode'
  | 'linearConnected'
  | 'linearFilter'
  | 'linearOrderBy'
  | 'provider'
  | 'selectedLinearTeamIds'
  | 'selectedLinearWorkspaceId'
>

/**
 * The inputs that pick GitHub's or the Linear board's rows, or null for a list with no read behind it
 * (Project mode, Linear disconnected). `repoKey` is the saved repo filter, not the reconciled one: it is
 * known before the repo list loads.
 */
export function taskListParams(input: TaskListInput, repoKey: string): HostQueryParams | null {
  const { appliedQuery: query, provider } = input
  if (provider === 'github') {
    return input.githubMode === 'items'
      ? { provider, kind: input.githubKind, query, repos: repoKey }
      : null
  }
  return input.linearConnected
    ? {
        provider,
        workspace: input.selectedLinearWorkspaceId,
        teams: [...input.selectedLinearTeamIds].sort().join('\n'),
        filter: input.linearFilter,
        order: input.linearOrderBy,
        query
      }
    : null
}
