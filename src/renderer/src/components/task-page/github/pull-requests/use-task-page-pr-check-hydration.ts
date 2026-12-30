import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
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
import { deriveTaskPagePRCheckSummary } from '../../task-page-pr-check-summary'
import { PR_CHECKS_EAGER_PREFETCH_LIMIT } from '../../task-page-source-context'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { sameOptionalGitHubOwnerRepo } from './task-page-github-review-model'
import { recomputeOn } from '@/lib/recompute-on'
import { readTaskPRChecks } from './task-pr-check-admission'
import {
  readTaskPRCheckReplay,
  recordTaskPRCheckReplay,
  useTaskPRCheckReplays
} from './task-pr-check-replays'

function hasChecks(
  row: Partial<GitHubWorkItem>,
  contract: Pick<PRCheckContract, 'complete' | 'scope'>
): boolean {
  return (
    Boolean(row.checksSummary) &&
    (!contract.complete || completePRCheckOwnerScope(row) === contract.scope)
  )
}

export function useTaskPagePRCheckHydration(
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'repoScope'
    | 'sourceState'
    | 'resumeState'
    | 'githubModeState'
    | 'githubSearch'
    | 'githubPages'
    | 'githubLoad'
    | 'githubSources'
  >,
  filteredWorkItems: GitHubWorkItem[],
  showPRManagementColumns: boolean
) {
  const { repos } = groups.repoCatalog
  const { taskSource } = groups.sourceState
  const { githubMode } = groups.githubModeState
  const { patchTaskPageWorkItemRows } = groups.githubSources
  const { fetchPRChecks } = appStoreActions
  const sourceContracts = useMemo(
    () =>
      groups.repoScope.selectedRepos.map((repo) => {
        const source = getTaskPageRepoSourceContext(repo, 'github')
        return { source, target: getGitHubSourceRuntimeTarget(source) }
      }),
    [groups.repoScope.selectedRepos]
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
          groups.githubLoad.selectedReposKey,
          groups.githubLoad.taskRefreshNonce,
          groups.repoCatalog.workItemsInvalidationNonce,
          groups.githubSearch.appliedTaskSearch,
          // Applying the resume state raises the pagination generation, which drops in-flight reads.
          groups.resumeState.taskResumeApplied
        ],
        () => new Map<string, PRCheckContract>()
      ),
    [
      groups.githubLoad.selectedReposKey,
      groups.githubLoad.taskRefreshNonce,
      groups.repoCatalog.workItemsInvalidationNonce,
      groups.githubSearch.appliedTaskSearch,
      groups.resumeState.taskResumeApplied
    ]
  )
  const checkReplays = useTaskPRCheckReplays(groups)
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
        const generation = groups.githubPages.paginationGenerationRef.current
        const signal = checkReadAbort.current?.signal
        const contract = {
          ...runtimeContract,
          current: () =>
            !signal?.aborted &&
            runtimeContract.current() &&
            activeCheckReads.current === checkReads &&
            groups.githubPages.paginationGenerationRef.current === generation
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
        // In-flight and failed reads stay keyed; successful ones move to the replays.
        if (checkReads.get(readKey)?.current()) {
          return
        }
        const replay = readTaskPRCheckReplay(checkReplays, readKey)
        if (replay) {
          patchChecks(replay)
          return
        }
        checkReads.set(readKey, contract)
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
                omitMergeSettings: true,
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
              checkReads.delete(readKey)
              recordTaskPRCheckReplay(checkReplays, readKey, {
                contract: runtimeContract,
                patch,
                checks: Array.isArray(result) ? result : undefined,
                repoPath: repo.path,
                repoId: repo.id,
                item,
                sourceContext
              })
            }
            patchChecks(patch)
          })
          .catch(() => {})
      }),
    [
      localCapabilities,
      runtimeStatuses,
      checkReads,
      checkReplays,
      fetchPRChecks,
      groups.githubPages.paginationGenerationRef,
      patchTaskPageWorkItemRows,
      repos
    ]
  )
  const projectListHidden = groups.githubSearch.githubAllOfGitHubActive
  useEffect(() => {
    if (
      taskSource !== 'github' ||
      githubMode !== 'items' ||
      !showPRManagementColumns ||
      projectListHidden
    ) {
      return
    }
    for (const item of filteredWorkItems.slice(0, PR_CHECKS_EAGER_PREFETCH_LIMIT)) {
      ensurePRChecksLoaded(item)
    }
  }, [
    ensurePRChecksLoaded,
    filteredWorkItems,
    githubMode,
    projectListHidden,
    showPRManagementColumns,
    taskSource
  ])
  return ensurePRChecksLoaded
}
