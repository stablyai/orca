import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import {
  buildTaskPageGitHubWorkItemMutationPatch,
  type TaskPageGitHubMutationIntent
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-patches'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ParsedTaskQuery } from '../../../../../../shared/work-items/task-query'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitHubAssignableUser } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { useAppStore } from '@/store'
import {
  beginTaskPageGitHubWorkItemMutation,
  canStartTaskPageGitHubWorkItemMutation
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutations'
import {
  confirmTaskPageGitHubWorkItemMutation,
  rollbackTaskPageGitHubWorkItemMutation
} from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-lifecycle'

import type { TaskPageGitHubPatchWorkItem } from '@/components/task-page/github/mutations/task-page-github-work-item-mutation-types'
import {
  getTaskPageGitHubSoftHiddenItemKeys,
  subscribeTaskPageGitHubMutationRegistry,
  setTaskPageGitHubMutationQueryKey
} from '@/store/github/task-records/task-page-github-work-item-mutation-registry'
import { useMountedRef } from '../../../../hooks/useMountedRef'
import { getPullRequestQueuedMessage } from '@/components/github/pull-request-confirmation-copy'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type UseTaskPageGitHubWorkItemMutationArgs = {
  queryKey: string
  query: ParsedTaskQuery
  viewerLogin: string | null
  patchWorkItem: TaskPageGitHubPatchWorkItem
}

export function shouldSkipLocalViewerQualifiers(sourceContext?: TaskSourceContext | null): boolean {
  if (!sourceContext) {
    return false
  }
  // The local gh viewer cannot evaluate @me soft-hide for SSH/environment rows.
  const hostKind = parseExecutionHostId(sourceContext.hostId)?.kind
  if (hostKind === 'ssh' || hostKind === 'runtime') {
    return true
  }
  const providerHost =
    sourceContext.providerIdentity?.provider === 'github'
      ? sourceContext.providerIdentity.host?.toLowerCase()
      : undefined
  return Boolean(providerHost && providerHost !== 'github.com')
}

export function useTaskPageGitHubWorkItemMutation(args: UseTaskPageGitHubWorkItemMutationArgs): {
  run: (input: {
    item: GitHubWorkItem
    intent: TaskPageGitHubMutationIntent
    sourceContext?: TaskSourceContext | null
    mutate: () => Promise<{
      ok?: boolean
      queued?: boolean
      error?: string | { message?: string }
    } | void>
    successToast?: string
    errorToast: string
    serverEntityFromResult?: (result: unknown) => Partial<GitHubWorkItem> | undefined
  }) => Promise<'confirmed' | 'rolled_back' | 'stale'>
  isIntentPending: (input: {
    item: GitHubWorkItem
    intent: TaskPageGitHubMutationIntent
    sourceContext?: TaskSourceContext | null
  }) => boolean
  softHiddenItemKeys: ReadonlySet<string>
} {
  const patchWorkItem = args.patchWorkItem
  const mountedRef = useMountedRef()
  const activeQueryRef = useRef({
    query: args.query,
    queryKey: args.queryKey,
    viewerLogin: args.viewerLogin
  })
  activeQueryRef.current = {
    query: args.query,
    queryKey: args.queryKey,
    viewerLogin: args.viewerLogin
  }
  const [softHiddenItemKeys, setSoftHiddenItemKeys] = useState<ReadonlySet<string>>(
    () => new Set(getTaskPageGitHubSoftHiddenItemKeys())
  )

  useEffect(() => {
    setTaskPageGitHubMutationQueryKey(args.queryKey)
  }, [args.queryKey])

  useEffect(() => {
    setSoftHiddenItemKeys(new Set(getTaskPageGitHubSoftHiddenItemKeys()))
    return subscribeTaskPageGitHubMutationRegistry(() => {
      setSoftHiddenItemKeys(new Set(getTaskPageGitHubSoftHiddenItemKeys()))
    })
  }, [])

  const isIntentPending = useCallback(
    (input: {
      item: GitHubWorkItem
      intent: TaskPageGitHubMutationIntent
      sourceContext?: TaskSourceContext | null
    }) => !canStartTaskPageGitHubWorkItemMutation(input),
    []
  )

  const { query, queryKey, viewerLogin } = args

  const run = useCallback(
    async (input: {
      item: GitHubWorkItem
      intent: TaskPageGitHubMutationIntent
      sourceContext?: TaskSourceContext | null
      mutate: () => Promise<{
        ok?: boolean
        queued?: boolean
        error?: string | { message?: string }
        errorCode?: unknown
        errorDetail?: unknown
      } | void>
      successToast?: string
      errorToast: string
      serverEntityFromResult?: (result: unknown) => Partial<GitHubWorkItem> | undefined
    }): Promise<'confirmed' | 'rolled_back' | 'stale'> => {
      if (!canStartTaskPageGitHubWorkItemMutation(input)) {
        return 'stale'
      }
      const skipMeQualifiers = shouldSkipLocalViewerQualifiers(input.sourceContext)
      const cache = useAppStore.getState().githubTaskCache
      const binding = cache?.capture(
        getWorkItemRepo(useAppStore.getState().repos ?? [], input.item),
        input.sourceContext
      )
      const common =
        input.item.type === 'issue' &&
        (input.intent.type === 'setState' || input.intent.type === 'toggleAssignee')
      // The user acts on what the row showed, pending edits included; this value is never stored.
      const currentItem = cache?.projectItem(input.item) ?? input.item
      const built = buildTaskPageGitHubWorkItemMutationPatch(currentItem, input.intent)
      let settle: ((success: boolean) => GitHubWorkItem) | undefined
      const settleAccepted =
        common && binding && cache.canTrack(binding, input.item)
          ? (success: boolean) => settle?.(success) ?? currentItem
          : undefined
      const began = beginTaskPageGitHubWorkItemMutation({
        item: currentItem,
        settleAccepted,
        intent: input.intent,
        sourceContext: input.sourceContext,
        query,
        queryKey,
        viewerLogin,
        skipMeQualifiers,
        patchWorkItem
      })

      if (settleAccepted && binding) {
        const { listOp } = built.kind === 'list' ? built : { listOp: undefined }
        settle = cache.operation(
          currentItem,
          binding,
          listOp
            ? {
                assignees: Object.fromEntries(
                  listOp.logins.map((login, index): [string, GitHubAssignableUser | null] => [
                    login,
                    listOp.kind === 'add'
                      ? (listOp.users?.[index] ?? { login, name: null, avatarUrl: '' })
                      : null
                  ])
                )
              }
            : { state: built.next.state, stateReason: built.next.stateReason }
        )
      }
      try {
        const result = await input.mutate()
        const activeQuery = activeQueryRef.current
        const typed = result
        if (typed && typeof typed === 'object' && (typed.ok === false || typed.queued)) {
          const rolled = rollbackTaskPageGitHubWorkItemMutation({
            key: began.key,
            generation: began.generation,
            patchWorkItem,
            sourceContext: input.sourceContext,
            query: activeQuery.query,
            queryKey: activeQuery.queryKey,
            viewerLogin: activeQuery.viewerLogin,
            item: input.item
          })
          if (typed.ok !== false) {
            // Only added to the merge queue: the pull request is still open.
            if (rolled === 'rolled_back' && mountedRef.current) {
              toast.success(getPullRequestQueuedMessage())
            }
            useAppStore.getState().recordFeatureInteraction('github-tasks')
            return rolled
          }
          if (rolled === 'rolled_back' && mountedRef.current) {
            const message =
              typeof typed.error === 'string'
                ? codeHostErrorText({ ...typed, error: typed.error })
                : (typed.error?.message ?? input.errorToast)
            toast.error(message)
          }
          return rolled
        }

        const serverEntity = input.serverEntityFromResult?.(result)
        const confirmed = confirmTaskPageGitHubWorkItemMutation(began.key, began.generation, {
          query: activeQuery.query,
          queryKey: activeQuery.queryKey,
          viewerLogin: activeQuery.viewerLogin,
          item: input.item,
          serverEntity,
          patchWorkItem,
          sourceContext: input.sourceContext,
          // The separately registered TaskPage runner performs the revalidation.
          scheduleQuiet: false
        })
        if (confirmed === 'confirmed') {
          if (input.successToast && mountedRef.current) {
            toast.success(input.successToast)
          }
          useAppStore.getState().recordFeatureInteraction('github-tasks')
        }
        return confirmed
      } catch (err) {
        const activeQuery = activeQueryRef.current
        const rolled = rollbackTaskPageGitHubWorkItemMutation({
          key: began.key,
          generation: began.generation,
          patchWorkItem,
          sourceContext: input.sourceContext,
          query: activeQuery.query,
          queryKey: activeQuery.queryKey,
          viewerLogin: activeQuery.viewerLogin,
          item: input.item
        })
        if (rolled === 'rolled_back' && mountedRef.current) {
          toast.error(readIpcErrorDetail(err) ?? input.errorToast)
        }
        return rolled
      }
    },
    [query, queryKey, viewerLogin, mountedRef, patchWorkItem]
  )

  // Every pending-op change notifies the registry and replaces softHiddenItemKeys, so rows still re-read isIntentPending.
  return useMemo(
    () => ({ run, isIntentPending, softHiddenItemKeys }),
    [run, isIntentPending, softHiddenItemKeys]
  )
}
