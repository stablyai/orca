import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { recomputeOn } from '../../../../hooks/recompute-on'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  fetchMergePR,
  fetchRemovePRReviewers,
  fetchRequestPRReviewers,
  fetchRerunPRChecks,
  fetchSetPRAutoMerge,
  fetchUpdatePRState
} from '../../github-operations/github-pr-mutations'
import {
  fetchMarkPRDraft,
  fetchMarkPRReadyForReview
} from '../../github-operations/github-pr-draft-mutations'
import type { GitHubPrRepoSlug } from '../../github-operations/github-pr-repo-slug'
import type { UnvalidatedRpcRequestPort } from '../../../../transport/rpc/unvalidated-rpc-request-port'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import {
  getPRCheckRerunHeadSha,
  normalizePRCheckHeadSha
} from '#shared/github/checks/pr-check-head'
import type { GitLabAssignableUser, GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import {
  createGitLabPrActionMutations,
  createGitLabReviewerMutationQueue
} from './gitlab-pr-actions'
import { gitlabAssignableUsersQuery } from '../mobile-pr-queries'
import { hostQueryKey } from '../../../../query/host-query-key'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'
import { PrActionsEngine, type PrActionBusyKey } from './pr-actions-engine'
import type { PrActionMutations } from './pr-action-mutation-contract'

export type PrActionsInput = {
  hostId?: string
  provider?: PrSidebarProvider
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  prNumber: number
  prHeadSha?: string | null
  prRepo?: GitHubPrRepoSlug | null
  gitlabProject?: GitLabProjectRef | null
  checks?: readonly PRCheckDetail[]
  gitlabReviewers?: readonly GitLabAssignableUser[] | null
  gitlabAssignableUsers?: readonly GitLabAssignableUser[] | null
  refetch: (action: PrActionBusyKey) => void | Promise<void>
  mutations?: PrActionMutations
}

function realMutations(client: UnvalidatedRpcRequestPort, worktreeId: string): PrActionMutations {
  return {
    mergePR: (args) => fetchMergePR(client, worktreeId, args),
    setPRAutoMerge: (args) => fetchSetPRAutoMerge(client, worktreeId, args),
    updatePRState: (args) => fetchUpdatePRState(client, worktreeId, args),
    markReadyForReview: (args) => fetchMarkPRReadyForReview(client, worktreeId, args),
    markDraft: (args) => fetchMarkPRDraft(client, worktreeId, args),
    requestReviewers: (args) => fetchRequestPRReviewers(client, worktreeId, args),
    removeReviewers: (args) => fetchRemovePRReviewers(client, worktreeId, args),
    rerunChecks: (args) => fetchRerunPRChecks(client, worktreeId, args)
  }
}

const NO_CHECKS: readonly PRCheckDetail[] = []
const NO_REVIEWERS: readonly GitLabAssignableUser[] = []

export function useMobilePrActions(input: PrActionsInput) {
  const {
    hostId = '',
    provider = 'github',
    client,
    connState,
    worktreeId,
    prNumber,
    prHeadSha,
    prRepo,
    gitlabProject = null,
    checks = NO_CHECKS,
    gitlabReviewers,
    gitlabAssignableUsers,
    refetch
  } = input
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const [, forceRender] = useReducer((n: number) => n + 1, 0)
  const gitlabQueueIdentity = `${worktreeId}:${prNumber}:${gitlabProject ? `${gitlabProject.host}/${gitlabProject.path}` : ''}`
  const reviewerQueue = useMemo(
    () => recomputeOn([gitlabQueueIdentity], createGitLabReviewerMutationQueue),
    [gitlabQueueIdentity]
  )
  const buildMutations = () =>
    input.mutations ??
    (!client
      ? noopMutations()
      : provider === 'gitlab'
        ? createGitLabPrActionMutations(client, worktreeId, {
            projectRef: gitlabProject,
            checks,
            reviewers: gitlabReviewers ?? NO_REVIEWERS,
            reviewerQueue,
            readAssignableUsers: () =>
              gitlabAssignableUsers ??
              queryClient.getQueryData<GitLabAssignableUser[]>(
                hostQueryKey(
                  hostId,
                  gitlabAssignableUsersQuery.family,
                  { exec, worktree: worktreeId },
                  {}
                )
              ) ??
              []
          })
        : realMutations(client, worktreeId))

  const checksHeadSha =
    normalizePRCheckHeadSha(getPRCheckRerunHeadSha(checks, prHeadSha ?? undefined)) ?? null

  const engineRef = useRef<PrActionsEngine | null>(null)
  if (engineRef.current === null) {
    engineRef.current = new PrActionsEngine({
      mutations: buildMutations(),
      provider,
      prNumber,
      prRepo,
      gitlabProject,
      checksHeadSha,
      refetch,
      onChange: forceRender
    })
  }
  const engine = engineRef.current

  useEffect(() => {
    engine.updateConfig({
      mutations: buildMutations(),
      provider,
      prNumber,
      prRepo,
      gitlabProject,
      checksHeadSha,
      refetch,
      onChange: forceRender
    })
  }, [
    engine,
    input.mutations,
    provider,
    client,
    worktreeId,
    prNumber,
    prRepo,
    gitlabProject,
    checks,
    checksHeadSha,
    gitlabReviewers,
    reviewerQueue,
    hostId,
    exec,
    queryClient,
    gitlabAssignableUsers,
    refetch
  ])

  const ready = input.mutations !== undefined || (client !== null && connState === 'connected')

  return {
    busy: engine.busy,
    isBusy: useCallback((key: PrActionBusyKey) => engine.isBusy(key), [engine]),
    error: engine.error,
    blocked: engine.blocked,
    clearError: useCallback(() => engine.clearError(), [engine]),
    clearBlocked: useCallback(() => engine.clearBlocked(), [engine]),
    merge: useCallback(
      (...args: Parameters<PrActionsEngine['merge']>): Promise<boolean> =>
        ready ? engine.merge(...args) : Promise.resolve(false),
      [engine, ready]
    ),
    setAutoMerge: useCallback(
      (enabled: boolean, method?: Parameters<PrActionsEngine['setAutoMerge']>[1]) => {
        if (ready) {
          void engine.setAutoMerge(enabled, method)
        }
      },
      [engine, ready]
    ),
    updateState: useCallback(
      (state: 'open' | 'closed') => {
        if (ready) {
          void engine.updateState(state)
        }
      },
      [engine, ready]
    ),
    markReadyForReview: useCallback(() => {
      if (ready) {
        void engine.setDraft(false)
      }
    }, [engine, ready]),
    markDraft: useCallback(() => {
      if (ready) {
        void engine.setDraft(true)
      }
    }, [engine, ready]),
    requestReviewer: useCallback(
      (login: string) => {
        if (ready) {
          void engine.requestReviewer(login)
        }
      },
      [engine, ready]
    ),
    removeReviewer: useCallback(
      (login: string) => {
        if (ready) {
          void engine.removeReviewer(login)
        }
      },
      [engine, ready]
    ),
    rerunFailingChecks: useCallback(
      (heads: { headSha?: string; expectedHeadSha?: string }) => {
        if (ready) {
          void engine.rerunFailingChecks(heads)
        }
      },
      [engine, ready]
    ),
    resolveAutoMerge: useCallback(
      (authoritative: boolean) => engine.resolveAutoMerge(authoritative),
      [engine]
    ),
    resolveState: useCallback(
      (authoritative: Parameters<PrActionsEngine['resolveState']>[0]) =>
        engine.resolveState(authoritative),
      [engine]
    ),
    resolveReviewerRequested: useCallback(
      (login: string, authoritative: boolean) =>
        engine.resolveReviewerRequested(login, authoritative),
      [engine]
    )
  }
}

// Keep inert mutations until a client exists; the ready gate prevents sending them.
function noopMutations(): PrActionMutations {
  const fail = async () => ({ ok: false as const, error: 'Not connected' })
  return {
    mergePR: fail,
    setPRAutoMerge: fail,
    updatePRState: fail,
    markReadyForReview: fail,
    markDraft: fail,
    requestReviewers: fail,
    removeReviewers: fail,
    rerunChecks: fail
  }
}

export type MobilePrActions = ReturnType<typeof useMobilePrActions>
