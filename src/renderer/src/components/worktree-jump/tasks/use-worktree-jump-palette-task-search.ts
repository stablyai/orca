import { useTranslate } from '@/i18n/use-translate'
import { useGitHubTaskItems } from '@/lib/work-items/github/useGitHubTaskItems'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { forEachFairlyWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import { createCmdJTaskSearchRequests } from '../../cmd-j/task-search-requests'
import { taskResultHostLabel, taskSourceFailureLabels } from '../../cmd-j/task-source-host-label'
import {
  isCmdJTaskSearchQuery,
  makeCmdJTaskSearchResult,
  mergeCmdJTaskSearchResults,
  type CmdJTaskSearchResult
} from '../../cmd-j/task-search-results'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteFilter } from '../results/use-worktree-jump-palette-filter'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isRuntimeHostKnownUnreachable } from '../../../runtime/hosts/connections/runtime-host-connection-state'
import { translateHostDisplayLabel } from '../../../runtime/hosts/display/execution-host-label'
import { taskSearchWslRefusal } from './worktree-jump-palette-task-search-status'
const TASK_SEARCH_DEBOUNCE_MS = 600

type Input = Pick<
  WorktreeJumpPaletteStoreState,
  'visible' | 'repos' | 'settings' | 'runtimeStatusByEnvironmentId'
> &
  Pick<WorktreeJumpPaletteLocalState, 'query'> &
  Pick<WorktreeJumpPaletteFilter, 'filter' | 'hostOptions' | 'filterModel' | 'defaultHostId'>
type SearchSnapshot = {
  key: string
  session: object
  results: CmdJTaskSearchResult[]
  /** Requests still out, including the debounce; `loading` is its delayed visible form. */
  pending: boolean
  hasSources: boolean
  loading: boolean
  failures: {
    requestId: string
    provider: string
    hostId: ExecutionHostId
    hostLabel: string
    repoPath: string | undefined
    /** The stopped or unverifiable distro's refusal text, which a Retry may lift. */
    wslRefusal: string | null
  }[]
}
const EMPTY_RESULTS: CmdJTaskSearchResult[] = []
const EMPTY_FAILURES: string[] = []

export function useWorktreeJumpPaletteTaskSearch({
  visible,
  query,
  repos,
  settings,
  filter,
  hostOptions,
  filterModel,
  defaultHostId,
  runtimeStatusByEnvironmentId
}: Input) {
  const t = useTranslate()
  const connectionScope = useAppStoreFields(
    ['jiraConnectionRevisions', 'linearStatus', 'linearStatusContextKey'],
    useShallow((state) => ({
      jira: state.jiraConnectionRevisions,
      linear: state.linearStatus,
      linearContext: state.linearStatusContextKey
    }))
  )
  const [snapshot, setSnapshot] = useState<SearchSnapshot | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)
  const forceHostRecheck = useRef(false)
  // Retry's wake rides only its own search of the refused sources; typing after it is passive.
  const pendingWake = useRef<{ key: string; requestIds: ReadonlySet<string> } | null>(null)
  const hostLabels = useMemo(
    () => new Map(hostOptions.map((host) => [host.id, translateHostDisplayLabel(host, t)])),
    [hostOptions, t]
  )
  // Same skip as the Tasks page: a host still on its first check is asked.
  const unreachableHostIds = useMemo(
    () =>
      new Set<string>(
        [...runtimeStatusByEnvironmentId].flatMap(([environmentId, status]) =>
          isRuntimeHostKnownUnreachable(status.snapshot)
            ? [toRuntimeExecutionHostId(environmentId)]
            : []
        )
      ),
    [runtimeStatusByEnvironmentId]
  )
  const session = useMemo(() => ({ visible }), [visible])
  const expanded = filter.hostIds.flatMap((id) => [
    id,
    ...(filterModel.equivalentHostIdsById?.get(id) ?? [])
  ])
  const effectiveFilter = { ...filter, hostIds: [...new Set(expanded)] }
  const searchEnabled = visible && isCmdJTaskSearchQuery(query)
  const searchKey = JSON.stringify([
    query.trim(),
    effectiveFilter,
    defaultHostId,
    settings?.visibleTaskProviders,
    settings?.jiraIntegrationVisible,
    settings?.linearIntegrationVisible,
    repos.map((repo) => [
      repo.id,
      repo.path,
      getRepoExecutionHostId(repo),
      repo.gitRemoteIdentity,
      repo.ghAccount,
      repo.issueSourcePreference,
      repo.kind
    ]),
    connectionScope,
    [...unreachableHostIds]
  ])
  const requestKey = `${searchKey}\0${retryNonce}`
  const buildRequests = useEffectEvent((signal: AbortSignal) =>
    createCmdJTaskSearchRequests({
      query: query.trim(),
      repos,
      settings,
      accountBackedTaskSourceHostId: defaultHostId,
      filter: effectiveFilter,
      hostLabels,
      unreachableHostIds,
      wakeRequestIds:
        pendingWake.current?.key === requestKey ? pendingWake.current.requestIds : undefined,
      signal
    })
  )
  // The request a skipped host would have made was the dial that notices it came back; one status check stands in.
  // `force` for a user's Retry, which must not wait out a failed host's backoff.
  const recheckSkippedHosts = useEffectEvent((requests: readonly { hostId: ExecutionHostId }[]) => {
    const force = forceHostRecheck.current ? ({ force: true } as const) : undefined
    forceHostRecheck.current = false
    for (const hostId of new Set(requests.map((request) => request.hostId))) {
      const host = parseExecutionHostId(hostId)
      if (host?.kind === 'runtime' && unreachableHostIds.has(hostId)) {
        void useAppStore
          .getState()
          .refreshRuntimeEnvironmentStatus(host.environmentId, undefined, force)
      }
    }
  })
  useEffect(() => {
    // A Retry's wake belongs to its own search only; typing away, closing or disabling drops it.
    if (!searchEnabled || pendingWake.current?.key !== requestKey) {
      pendingWake.current = null
    }
    if (!searchEnabled) {
      return
    }
    const controller = new AbortController()
    const resultsByRequest = new Map<string, CmdJTaskSearchResult[]>()
    const failures: SearchSnapshot['failures'] = []
    const requests = buildRequests(controller.signal)
    let loadingVisible = false
    let pending = requests.length
    const snapshotNow = (): SearchSnapshot => ({
      key: requestKey,
      session,
      results: mergeCmdJTaskSearchResults([...resultsByRequest.values()]),
      pending: pending > 0,
      hasSources: requests.length > 0,
      loading: pending > 0 && loadingVisible,
      failures: [...failures]
    })
    const publish = (): void => {
      if (!controller.signal.aborted) {
        setSnapshot(snapshotNow())
      }
    }
    // Pending before the debounce follows the last search's sources; republish only when that flips,
    // so typing costs no extra render. A re-run of the same key replaces its settled results.
    setSnapshot((previous) =>
      previous?.session === session &&
      previous.key !== requestKey &&
      previous.hasSources === requests.length > 0
        ? previous
        : snapshotNow()
    )
    if (requests.length === 0) {
      return () => controller.abort()
    }
    const loadingTimer = setTimeout(() => {
      loadingVisible = true
      publish()
    }, TASK_SEARCH_DEBOUNCE_MS + 200)
    const debounce = setTimeout(() => {
      if (pendingWake.current?.key === requestKey) {
        pendingWake.current = null
      }
      recheckSkippedHosts(requests)
      // Account sources go first so many repositories cannot hold their results behind a long queue.
      requests.sort(
        (a, b) =>
          Number(a.provider === 'github' || a.provider === 'gitlab') -
          Number(b.provider === 'github' || b.provider === 'gitlab')
      )
      // Per-host fair share: a host whose searches hang cannot hold every worker from healthy hosts.
      void forEachFairlyWithConcurrency(
        requests,
        4,
        (request) => request.hostId,
        async (request) => {
          try {
            const results = await request.run((partial) => {
              resultsByRequest.set(request.id, partial)
              publish()
            })
            resultsByRequest.set(request.id, results)
          } catch (error) {
            if (!controller.signal.aborted) {
              failures.push({
                requestId: request.id,
                provider: request.provider,
                hostId: request.hostId,
                hostLabel: request.hostLabel,
                repoPath: request.repoPath,
                wslRefusal: taskSearchWslRefusal(error)
              })
            }
          } finally {
            pending -= 1
            publish()
          }
        }
      ).then(() => {
        clearTimeout(loadingTimer)
        publish()
      })
    }, TASK_SEARCH_DEBOUNCE_MS)
    return () => {
      controller.abort()
      clearTimeout(debounce)
      clearTimeout(loadingTimer)
    }
  }, [searchEnabled, session, requestKey])
  const sessionSnapshot = snapshot?.session === session ? snapshot : null
  const current = searchEnabled && sessionSnapshot?.key === requestKey ? sessionSnapshot : null
  const githubItems = useMemo(
    () =>
      (current?.results ?? EMPTY_RESULTS).flatMap((r) =>
        r.task.provider === 'github' ? [r.task.issue] : []
      ),
    [current?.results]
  )
  const projected = useGitHubTaskItems(githubItems)
  const taskItems = useMemo(() => {
    let index = 0
    return (current?.results ?? EMPTY_RESULTS).flatMap((raw) => {
      const issue = raw.task.provider === 'github' ? projected[index++] : undefined
      if (issue && issue.state !== 'open') {
        return []
      }
      const result =
        raw.task.provider === 'github' && issue && issue !== raw.task.issue
          ? makeCmdJTaskSearchResult(
              { provider: 'github', issue },
              raw.sourceContext,
              raw.initialRepoId,
              raw.hostLabel,
              raw.repoPath
            )
          : raw
      return [
        {
          id: result.id,
          type: 'task' as const,
          result: {
            ...result,
            hostLabel: taskResultHostLabel(result, hostLabels)
          }
        }
      ]
    })
  }, [current?.results, projected, hostLabels])
  const taskSearchFailures = useMemo(
    () => (current ? taskSourceFailureLabels(current.failures, hostLabels) : EMPTY_FAILURES),
    [current, hostLabels]
  )
  const retryTaskSearch = (): void => {
    forceHostRecheck.current = true
    const refused = (current?.failures ?? []).filter(({ wslRefusal }) => wslRefusal !== null)
    pendingWake.current = refused.length
      ? {
          key: `${searchKey}\0${retryNonce + 1}`,
          requestIds: new Set(refused.map(({ requestId }) => requestId))
        }
      : null
    setRetryNonce(retryNonce + 1)
  }
  return {
    taskItems,
    taskSearchLoading: current?.loading ?? false,
    // Before this key publishes, the last search's sources say whether results may still come.
    taskSearchPending:
      searchEnabled && (current ? current.pending : sessionSnapshot?.hasSources !== false),
    taskSearchFailures,
    taskSearchWslRefusals: current?.failures.flatMap(({ wslRefusal }) => wslRefusal ?? []) ?? [],
    retryTaskSearch
  }
}
export type WorktreeJumpPaletteTaskSearch = ReturnType<typeof useWorktreeJumpPaletteTaskSearch>
