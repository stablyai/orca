import { GITHUB_IDLE_PREVIEW_CAPABILITY as IDLE_PREVIEW } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { peekRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  capturePRCheckContract,
  type PRCheckContract
} from '../../source-control/checks/pr-check-observation-contract'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { acceptPRCheckObservation } from '../../../../../shared/github/checks/complete-pr-check-owner'
import type { GhAccountBinding } from '../../../../../shared/github/accounts/account-binding'
import { getWorkItemRepo } from '../work-item-repo-row'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { callGitHubTargetOperation } from './github-work-item-target-request'
import {
  GITHUB_EXACT_OPERATION_UNSUPPORTED,
  matchesGitHubWorkItemTarget,
  GitHubWorkItemTargetError,
  requireGitHubWorkItemTargetDetails
} from '../../../../../shared/github/work-items/work-item-target'
import {
  getGitHubRuntimeRepoId,
  getGitHubSourceRuntimeHost,
  getGitHubSourceRuntimeTarget
} from './github-source-runtime-context'

// The store is imported lazily here, so read host statuses from its owner once it has loaded.
const statusReader = (store: Parameters<typeof runtimeStatusSubscriptionsFor>[0]) => () =>
  runtimeStatusSubscriptionsFor(store).readStatuses()

type GitHubWorkItemLookupArgs = {
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  number: number
  type?: 'issue' | 'pr'
  checkContract?: PRCheckContract
  /** A user act (submit, pasted link, Refresh) may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

type GitHubWorkItemByOwnerRepoLookupArgs = GitHubWorkItemLookupArgs & {
  owner: string
  repo: string
  host?: string
  type: 'issue' | 'pr'
  /** One light call for hover cards; older hosts ignore it. */
  preview?: boolean
  speculative?: AbortSignal
  accepts?: () => boolean
  rpcOptions?: Parameters<typeof callRuntimeRpc>[3]
}

type GitHubWorkItemDetailsLookupArgs = {
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  number: number
  type: 'issue' | 'pr'
  ownerRepo?: GitHubOwnerRepo | null
  target?: RuntimeClientTarget
  canonical?: boolean
  expectedGhAccount?: GhAccountBinding | null
  accepts?: () => boolean
  rpcOptions?: Parameters<typeof callRuntimeRpc>[3]
  /** A dialog opened by a click, Retry or Refresh may start a stopped WSL distro. */
  wakeWslDistro?: boolean
}

function runtimeRepoId(args: Pick<GitHubWorkItemLookupArgs, 'repoId' | 'sourceContext'>): string {
  return getGitHubRuntimeRepoId(args.sourceContext, args.repoId)
}

/** Issue readings feed the shared task records; pull requests never have one, so their lookups skip it. */
async function captureTaskRecords(args: GitHubWorkItemLookupArgs) {
  if (args.type === 'pr') {
    return undefined
  }
  const { useAppStore } = await import('@/store/index')
  const state = useAppStore.getState()
  const cache = state.githubTaskCache
  const repo = getWorkItemRepo(state.repos ?? [], {
    repoId: args.repoId,
    repoHostId: args.sourceContext?.hostId
  })
  return cache && { cache, binding: cache.capture(repo, args.sourceContext) }
}

export async function lookupGitHubWorkItemForSource(
  args: GitHubWorkItemLookupArgs
): Promise<GitHubWorkItem | null> {
  const records = await captureTaskRecords(args)
  const target = getGitHubSourceRuntimeTarget(args.sourceContext)
  const contract =
    args.type === 'pr'
      ? (args.checkContract ??
        capturePRCheckContract(
          statusReader((await import('@/store/index')).useAppStore),
          target,
          args.sourceContext
        ))
      : null
  const item =
    target.kind === 'environment'
      ? await callRuntimeRpc<Omit<GitHubWorkItem, 'repoId'> | null>(
          target,
          'github.workItem',
          {
            repo: runtimeRepoId(args),
            number: args.number,
            type: args.type
          },
          {
            timeoutMs: 30_000,
            ...(args.checkContract ? contract?.rpcOptions : contract?.sourceRpcOptions)
          }
        )
      : await window.api.gh.workItem({
          repoPath: args.repoPath,
          repoId: args.repoId,
          number: args.number,
          type: args.type,
          ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
        })
  if (contract && !(args.checkContract ? contract.current() : contract.sourceCurrent())) {
    return null
  }
  let row: GitHubWorkItem | null = item ? { ...item, repoId: args.repoId } : null
  if (row && contract?.complete && contract.current() && !('preview' in args && args.preview)) {
    row = acceptPRCheckObservation(row, null, { ...contract, current: contract.current() })
  }
  return row && records ? records.cache.acceptSearch([row], records.binding)[0] : row
}

export async function lookupGitHubWorkItemByOwnerRepoForSource(
  args: GitHubWorkItemByOwnerRepoLookupArgs
): Promise<GitHubWorkItem | null> {
  if (args.accepts?.() === false) {
    return null
  }
  const records = await captureTaskRecords(args)
  const target = getGitHubSourceRuntimeTarget(args.sourceContext)
  const contract =
    args.type === 'pr' || (args.speculative && target.kind === 'environment')
      ? (args.checkContract ??
        capturePRCheckContract(
          statusReader((await import('@/store/index')).useAppStore),
          target,
          args.sourceContext
        ))
      : null
  if (args.speculative?.aborted || args.accepts?.() === false) {
    return null
  }
  if (args.speculative && target.kind === 'environment') {
    const id = contract?.sourceRpcOptions.expectedEnvironmentRuntimeId
    if (!id || !peekRuntimeEnvironmentCapability(target.environmentId, IDLE_PREVIEW, id)) {
      return null
    }
  }
  const speculative = args.speculative ? true : undefined
  const item =
    target.kind === 'environment'
      ? await callRuntimeRpc<Omit<GitHubWorkItem, 'repoId'> | null>(
          target,
          'github.workItemByOwnerRepo',
          {
            repo: runtimeRepoId(args),
            owner: args.owner,
            ownerRepo: args.repo,
            ...(args.host ? { host: args.host } : {}),
            number: args.number,
            type: args.type,
            ...(args.preview ? { preview: true, speculative } : {})
          },
          {
            timeoutMs: 30_000,
            ...(args.checkContract ? contract?.rpcOptions : contract?.sourceRpcOptions),
            ...args.rpcOptions,
            ...(args.speculative ? { background: true } : {}),
            beforeSend: () => {
              const contractOptions = args.checkContract
                ? contract?.rpcOptions
                : contract?.sourceRpcOptions
              contractOptions?.beforeSend?.()
              args.rpcOptions?.beforeSend?.()
              if (args.speculative?.aborted || args.accepts?.() === false) {
                throw new Error('Task source changed.')
              }
            }
          }
        )
      : await window.api.gh.workItemByOwnerRepo({
          repoPath: args.repoPath,
          repoId: args.repoId,
          sourceContext: args.sourceContext,
          owner: args.owner,
          repo: args.repo,
          ...(args.host ? { host: args.host } : {}),
          number: args.number,
          type: args.type,
          ...(args.preview ? { preview: true, speculative } : {}),
          ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
        })
  if (args.accepts?.() === false) {
    return null
  }
  if (contract && !(args.checkContract ? contract.current() : contract.sourceCurrent())) {
    return null
  }
  let row: GitHubWorkItem | null = item ? { ...item, repoId: args.repoId } : null
  const requestedTarget = {
    repository: { owner: args.owner, repo: args.repo, ...(args.host ? { host: args.host } : {}) },
    number: args.number,
    type: args.type
  }
  // A preview asked for as an issue answers with the pull request when the number is one, as bare
  // `#N` links are; the repository and number still have to be the ones asked for.
  const answeredTarget =
    row && args.preview ? { ...requestedTarget, type: row.type } : requestedTarget
  if (row && !matchesGitHubWorkItemTarget(row, answeredTarget)) {
    throw new GitHubWorkItemTargetError(requestedTarget)
  }
  if (row && contract?.complete && contract.current() && !('preview' in args && args.preview)) {
    row = acceptPRCheckObservation(row, null, { ...contract, current: contract.current() })
  }
  // A canonical verification read publishes through its record, not as a search reading.
  return row && records && !args.accepts
    ? records.cache.acceptSearch([row], records.binding)[0]
    : row
}

export async function lookupGitHubWorkItemDetailsForSource(
  args: GitHubWorkItemDetailsLookupArgs
): Promise<GitHubWorkItemDetails | null> {
  if (args.accepts?.() === false) {
    return null
  }
  const sourceContext = args.sourceContext
  const runtimeHost = getGitHubSourceRuntimeHost(sourceContext)
  const contract =
    args.type === 'pr'
      ? capturePRCheckContract(
          statusReader((await import('@/store/index')).useAppStore),
          args.target ?? getGitHubSourceRuntimeTarget(sourceContext),
          sourceContext
        )
      : null
  let result: GitHubWorkItemDetails | null
  try {
    result = await callGitHubTargetOperation<GitHubWorkItemDetails | null>({
      target:
        args.target ??
        (runtimeHost
          ? { kind: 'environment', environmentId: runtimeHost.environmentId }
          : { kind: 'local' }),
      ownerRepo: args.ownerRepo,
      expectedGhAccount: args.expectedGhAccount,
      canonical: args.canonical ?? false,
      read: true,
      method: 'github.workItemDetails',
      params: {
        repo: getGitHubRuntimeRepoId(sourceContext, args.repoId),
        number: args.number,
        type: args.type
      },
      rpcOptions: {
        ...contract?.sourceRpcOptions,
        ...args.rpcOptions,
        beforeSend: () => {
          contract?.sourceRpcOptions.beforeSend?.()
          args.rpcOptions?.beforeSend?.()
          if (args.accepts?.() === false) {
            throw new Error('Task context changed.')
          }
        }
      },
      local: (exact) =>
        window.api.gh.workItemDetails({
          repoPath: args.repoPath,
          repoId: args.repoId,
          sourceContext,
          number: args.number,
          type: args.type,
          ...exact,
          ...(args.wakeWslDistro ? { wakeWslDistro: true } : {})
        })
    })
  } catch (error) {
    if (
      args.canonical &&
      error instanceof Error &&
      error.message === GITHUB_EXACT_OPERATION_UNSUPPORTED
    ) {
      return null
    }
    throw error
  }
  if (args.accepts?.() === false) {
    return null
  }
  if (contract && !contract.sourceCurrent()) {
    return null
  }
  if (result && contract?.complete && contract.current()) {
    result.item = acceptPRCheckObservation(result.item, null, {
      ...contract,
      current: contract.current()
    })!
  }
  if (args.ownerRepo) {
    requireGitHubWorkItemTargetDetails(result, {
      repository: args.ownerRepo,
      type: args.type,
      number: args.number
    })
  }
  return args.canonical && result?.item.assignees !== undefined
    ? { ...result, assignees: result.item.assignees.map((user) => user.login) }
    : result
}
