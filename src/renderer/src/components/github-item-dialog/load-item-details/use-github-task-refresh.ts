import { useGitHubItemTargetIdentity } from '@/lib/work-items/github/github-work-item-target-context'
import { toast } from 'sonner'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { translate } from '@/i18n/i18n'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { getGitHubSourceRuntimeHost } from '@/lib/work-items/github/github-source-runtime-context'
import { GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY } from '../../../../../shared/work-items/task-source-runtime-capabilities'
import {
  githubTaskExecutionIdentity,
  captureGitHubTaskTarget
} from '@/lib/work-items/github/github-task-target'
import {
  useCallback,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState
} from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'

import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

import { workItemDetailsCache } from '@/lib/work-items/github/work-item-details-cache'
import {
  startWorkItemDetailsFetch,
  loadCanonicalGitHubTaskDetails
} from './work-item-details-fetch-settle'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import { useMountedRef } from '@/hooks/useMountedRef'

export function useGitHubTaskRefresh({
  workItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin,
  onAccepted
}: {
  workItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubOwnerRepo
  onAccepted?: (item: GitHubWorkItem) => void
}) {
  const registeredRepo = useAppStoreKey('repos', (repos) =>
    workItem
      ? getWorkItemRepo(repos, {
          ...workItem,
          repoHostId: workItem.repoHostId ?? sourceContext?.hostId
        })
      : undefined
  )
  // A reconnect re-captures the binding (the fence each read and send carries); the target and its data keys stay.
  const executionIdentity = useAppStore(() => githubTaskExecutionIdentity(registeredRepo))
  const target = useMemo(
    () =>
      workItem?.type === 'issue' && sourceContext && registeredRepo
        ? captureGitHubTaskTarget(useAppStore.getState, workItem, sourceContext)
        : null,
    [workItem, sourceContext, registeredRepo]
  )
  const cache = useAppStoreKey('githubTaskCache')
  const { binding } = useMemo(
    () => ({
      executionIdentity,
      binding: target ? cache.capture(target.repo, target.source) : undefined
    }),
    [cache, target, executionIdentity]
  )
  const bindingKey = binding ? `${target?.key}\0${cache.bindingIdentity(binding)}` : target?.key
  // Disabled until known for this connection; a server known to lack canonical details explains why in the tooltip.
  const capabilityKey = target && `${target.key}\0${executionIdentity}`
  const [refreshCapability, setRefreshCapability] = useState<{
    key: string
    supported: boolean
  } | null>(null)
  const checkRefreshCapability = useEffectEvent(() => {
    let cancelled = false
    if (!target || !capabilityKey) {
      return
    }
    const host = getGitHubSourceRuntimeHost(target.source)
    if (!host) {
      setRefreshCapability({ key: capabilityKey, supported: true })
      return
    }
    const checked = binding
    void runtimeEnvironmentSupportsCapability(
      host.environmentId,
      GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY
    )
      .then((supported) => {
        if (!cancelled && checked && cache.current(checked)) {
          setRefreshCapability({ key: capabilityKey, supported })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRefreshCapability(null)
        }
      })
    return () => {
      cancelled = true
    }
  })
  useEffect(() => checkRefreshCapability(), [capabilityKey])
  const capability = refreshCapability?.key === capabilityKey ? refreshCapability : null
  const [refreshing, setRefreshing] = useState(false)
  const [acceptedRefresh, setAcceptedRefresh] = useState(0)
  const mounted = useMountedRef()
  const onAcceptedRef = useRef(onAccepted)
  useLayoutEffect(() => {
    onAcceptedRef.current = onAccepted
  }, [onAccepted])
  const intentRef = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      intentRef.current?.()
    },
    [bindingKey]
  )
  const identity = useGitHubItemTargetIdentity({
    workItem,
    repoPath,
    effectiveRepoId,
    sourceContext,
    projectOrigin,
    bindingKey
  })
  const { detailsCacheKey } = identity
  const refreshTask = useCallback(async () => {
    if (!target || !binding || !detailsCacheKey || !cache.current(binding)) {
      return
    }
    intentRef.current?.()
    let live = true
    let attempt: ReturnType<typeof startWorkItemDetailsFetch> | undefined
    let wake = () => {}
    // The record's own pending edits and write revision fence this read; no second registry.
    const unsubscribeCache = cache.subscribe(() => wake())
    const unsubscribeStore = useAppStore.subscribe(() => {
      if (!cache.current(binding)) {
        dispose()
      }
    })
    const dispose = () => {
      live = false
      attempt?.cancel()
      unsubscribeCache()
      unsubscribeStore()
      wake()
      if (intentRef.current === dispose) {
        intentRef.current = null
        if (mounted.current) {
          setRefreshing(false)
        }
      }
    }
    const alive = () => live && cache.current(binding)
    intentRef.current = dispose
    setRefreshing(true)
    try {
      while (alive()) {
        if (cache.isPending(target.item, binding)) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          continue
        }
        const loading = workItemDetailsCache.get(detailsCacheKey)?.pending
        if (loading) {
          // The ordinary load keeps its lenient result; the strict read runs once it settles.
          await Promise.race([
            loading.catch(() => null),
            new Promise<void>((resolve) => {
              wake = resolve
            })
          ])
          continue
        }
        const revision = cache.readRevision(target.item, binding)
        const accepts = () => alive() && cache.readRevision(target.item, binding) === revision
        attempt = startWorkItemDetailsFetch(
          detailsCacheKey,
          () => loadCanonicalGitHubTaskDetails(cache, binding, target, accepts),
          {
            userAction: true,
            isCurrent: accepts,
            onAccepted: (result) => {
              onAcceptedRef.current?.({ ...target.item, ...result.item })
              if (mounted.current) {
                setAcceptedRefresh((n) => n + 1)
              }
            }
          }
        )
        const outcome = await attempt.settled
        if (!alive()) {
          break
        }
        // An edit or details invalidation that crossed this read restarts it after pending edits settle.
        if (
          outcome.status === 'superseded' ||
          cache.readRevision(target.item, binding) !== revision
        ) {
          continue
        }
        // Each failed click reports once here; the entry keeps whatever it already showed.
        if (outcome.status === 'failed' && isWslDistroNotRunningRefusal(outcome.error)) {
          toast.error(outcome.error)
        } else if (outcome.status !== 'accepted') {
          toast.error(
            translate(
              'auto.components.GitHubItemDialog.refreshTaskFailed',
              'Unable to refresh this task. Try again.'
            )
          )
        }
        break
      }
    } finally {
      dispose()
    }
  }, [target, detailsCacheKey, mounted, binding, cache])

  return {
    binding,
    ...identity,
    expectedGhAccount: target ? target.expectedGhAccount : identity.expectedGhAccount,
    refreshTask,
    refreshing,
    acceptedRefresh,
    showRefreshTask: !!target,
    canRefreshTask: !!binding && !!capability?.supported,
    refreshUnsupported: capability?.supported === false
  }
}
