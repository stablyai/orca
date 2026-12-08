import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import {
  readLocalRuntimeCapabilityObservation,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import {
  capturePRCheckContract,
  type PRCheckContract
} from '@/lib/source-control/checks/pr-check-observation-contract'
import { getGitHubSourceRuntimeTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import {
  acceptPRCheckObservation,
  projectPRCheckOwner,
  completePRCheckOwnerScope
} from '../../../../../../shared/github/checks/complete-pr-check-owner'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { TaskPageJiraCreationMetadataModel } from '../../jira/creation/use-task-page-jira-creation-metadata'
import { deriveTaskPagePRCheckSummary } from '../../task-page-pr-check-summary'
import { PR_CHECKS_EAGER_PREFETCH_LIMIT } from '../../task-page-source-context'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { sameOptionalGitHubOwnerRepo } from './task-page-github-review-model'
import { recomputeOn } from '@/lib/recompute-on'
import { readTaskPRChecks } from './task-pr-check-admission'
import { useAppStore } from '@/store/index'
import {
  getPRChecksCacheTtl,
  prChecksCacheSuffix,
  sourceScopedRepoCacheKey
} from '@/store/github/cache/cache-identity'

function readCachedPRChecksObservedAt(
  repoPath: string,
  repoId: string,
  item: Pick<GitHubWorkItem, 'number' | 'headSha' | 'prRepo'>,
  sourceContext: ReturnType<typeof getTaskPageRepoSourceContext>
): number | undefined {
  const { checksCache } = useAppStore.getState()
  // A GitHub task source scopes the key by itself, so fetchPRChecks' repo-owner inputs do not apply.
  const key = (sha?: string) =>
    sourceScopedRepoCacheKey(
      repoPath,
      repoId,
      prChecksCacheSuffix(item.number, item.prRepo, sha),
      undefined,
      undefined,
      undefined,
      sourceContext,
      true
    )
  const cached = checksCache[key(item.headSha)] ?? (item.headSha ? checksCache[key()] : undefined)
  return cached && (!item.headSha || cached.headSha === item.headSha) ? cached.fetchedAt : undefined
}

function hasChecks(
  row: Partial<GitHubWorkItem>,
  contract: Pick<PRCheckContract, 'complete' | 'scope'>
): boolean {
  return (
    Boolean(row.checksSummary) &&
    (!contract.complete || completePRCheckOwnerScope(row) === contract.scope)
  )
}

type PRCheckRead = {
  contract: PRCheckContract
  patch?: Partial<GitHubWorkItem>
  observedAt?: number
  ttlMs?: number
}

export function useTaskPagePRCheckHydration(
  model: TaskPageJiraCreationMetadataModel,
  filteredWorkItems: GitHubWorkItem[],
  showPRManagementColumns: boolean
) {
  const { repos, fetchPRChecks, taskSource, githubMode, patchTaskPageWorkItemRows } = model
  const sourceContracts = useMemo(
    () =>
      model.selectedRepos.map((repo) => {
        const source = getTaskPageRepoSourceContext(repo, 'github')
        return { source, target: getGitHubSourceRuntimeTarget(source) }
      }),
    [model.selectedRepos]
  )
  const localSelected = sourceContracts.some(({ target }) => target.kind === 'local')
  const localCapabilities = useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    useCallback(
      () => (localSelected ? readLocalRuntimeCapabilityObservation() : null),
      [localSelected]
    )
  )
  const runtimeStatuses = useAppStoreWithHostStatuses((_state, statuses) =>
    sourceContracts
      .map(({ source, target }) => {
        const contract = capturePRCheckContract(() => statuses, target, source)
        return `${contract.scope}:${contract.complete}`
      })
      .join('|')
  )
  const checkReads = useMemo(
    () =>
      recomputeOn(
        [
          model.selectedReposKey,
          model.taskRefreshNonce,
          model.workItemsInvalidationNonce,
          model.appliedTaskSearch
        ],
        () => new Map<string, PRCheckRead>()
      ),
    [
      model.selectedReposKey,
      model.taskRefreshNonce,
      model.workItemsInvalidationNonce,
      model.appliedTaskSearch
    ]
  )
  const activeCheckReads = useRef<typeof checkReads | null>(null)
  const checkReadAbort = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    checkReadAbort.current = controller
    activeCheckReads.current = checkReads
    return () => {
      controller.abort()
      activeCheckReads.current = null
    }
  }, [checkReads])
  const ensurePRChecksLoaded = useMemo(
    () =>
      recomputeOn([localCapabilities, runtimeStatuses], () => (item: GitHubWorkItem): void => {
        if (item.type !== 'pr') {
          return
        }
        const repo = getWorkItemRepo(repos, item)
        if (!repo) {
          return
        }
        const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
        const runtimeTarget = getGitHubSourceRuntimeTarget(sourceContext)
        const runtimeContract = capturePRCheckContract(
          readRuntimeStatuses,
          runtimeTarget,
          sourceContext
        )
        const generation = model.paginationGenerationRef.current
        const signal = checkReadAbort.current?.signal
        const contract = {
          ...runtimeContract,
          current: () =>
            !signal?.aborted &&
            runtimeContract.current() &&
            activeCheckReads.current === checkReads &&
            model.paginationGenerationRef.current === generation
        }
        if (hasChecks(item, contract)) {
          return
        }
        const patchChecks = (patch: Partial<GitHubWorkItem>): void =>
          patchTaskPageWorkItemRows(
            {
              id: item.id,
              repoId: item.repoId
            },
            patch,
            (currentItem) =>
              currentItem.type === 'pr' &&
              (!contract.complete || currentItem.checksSummary === item.checksSummary) &&
              currentItem.headSha === item.headSha &&
              sameOptionalGitHubOwnerRepo(currentItem.prRepo, item.prRepo ?? null) &&
              (currentItem.checksSummary?.cancelled === undefined ||
                currentItem.checksSummary.state !== patch.checksSummary?.state ||
                contract.complete)
          )
        const readKey = JSON.stringify([
          item.repoId,
          item.id,
          item.headSha,
          item.prRepo ?? null,
          sourceContext,
          contract.complete
        ])
        const priorRead = checkReads.get(readKey)
        if (priorRead?.contract.current()) {
          if (!priorRead.patch) {
            return
          }
          const replayTtl = priorRead.ttlMs ?? getPRChecksCacheTtl(undefined)
          if (Date.now() - (priorRead.observedAt ?? 0) <= replayTtl) {
            patchChecks(priorRead.patch)
            return
          }
        }
        const entry: PRCheckRead = { contract }
        checkReads.set(readKey, entry)
        // The query's loaded/demanded rows bound attempts; eviction must not re-arm failed eager reads.
        const owner = resolvePullRequestRepo(item)
        const read = readTaskPRChecks(runtimeTarget, signal, async () => {
          if (!contract.current()) {
            return null
          }
          return contract.complete && owner
            ? lookupGitHubWorkItemByOwnerRepoForSource({
                repoPath: repo.path,
                repoId: repo.id,
                sourceContext,
                ...owner,
                number: item.number,
                type: 'pr',
                accepts: contract.current,
                checkContract: runtimeContract
              })
            : fetchPRChecks(
                repo.path,
                item.number,
                item.branchName,
                item.headSha,
                item.prRepo ?? null,
                {
                  repoId: repo.id,
                  sourceContext,
                  throwOnError: true
                }
              )
        })
        void read
          .then((result) => {
            if (!contract.current()) {
              return
            }
            const observed = Array.isArray(result) ? null : result
            if (
              contract.complete &&
              (!observed ||
                observed.headSha !== item.headSha ||
                !sameOptionalGitHubOwnerRepo(observed.prRepo ?? null, item.prRepo ?? null))
            ) {
              return
            }
            const checksSummary = Array.isArray(result)
              ? deriveTaskPagePRCheckSummary(result)
              : observed?.checksSummary
            if (!checksSummary && !contract.complete) {
              return
            }
            const accepted =
              observed &&
              acceptPRCheckObservation(observed, item, { ...contract, current: contract.current() })
            const patch =
              contract.complete && accepted
                ? projectPRCheckOwner(accepted, {
                    checksSummary: accepted.checksSummary,
                    number: item.number,
                    url: item.url,
                    prRepo: item.prRepo,
                    headSha: item.headSha
                  })
                : { checksSummary }
            // Keep only patches the row will skip on, so a reapply cannot repeat every render.
            if (hasChecks(patch, contract)) {
              entry.patch = patch
              const cachedObservedAt = Array.isArray(result)
                ? readCachedPRChecksObservedAt(repo.path, repo.id, item, sourceContext)
                : undefined
              entry.observedAt = cachedObservedAt ?? Date.now()
              // An empty detail list gets the demand path's shorter TTL; checks may start late.
              entry.ttlMs = getPRChecksCacheTtl(
                Array.isArray(result) ? { data: result, fetchedAt: entry.observedAt } : undefined
              )
            }
            patchChecks(patch)
          })
          .catch(() => {})
      }),
    [
      localCapabilities,
      runtimeStatuses,
      checkReads,
      fetchPRChecks,
      model.paginationGenerationRef,
      patchTaskPageWorkItemRows,
      repos
    ]
  )
  useEffect(() => {
    if (taskSource !== 'github' || githubMode !== 'items' || !showPRManagementColumns) {
      return
    }
    for (const item of filteredWorkItems.slice(0, PR_CHECKS_EAGER_PREFETCH_LIMIT)) {
      ensurePRChecksLoaded(item)
    }
  }, [ensurePRChecksLoaded, filteredWorkItems, githubMode, showPRManagementColumns, taskSource])
  return ensurePRChecksLoaded
}
