import type { StateCreator } from 'zustand'
import type {
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult,
  HostedReviewCreationEligibility,
  HostedReviewCreationEligibilityArgs,
  HostedReviewInfo
} from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { AppState } from '../../types'
import type { LinkedReviewHints } from './hosted-review-cache-identity'
import type {
  CreateHostedReviewStoreInput,
  CreateStackedHostedReviewStoreInput,
  HostedReviewCacheEntry,
  HostedReviewFetchOptions
} from './hosted-review-cache-state'

export type HostedReviewSlice = {
  hostedReviewCache: Record<string, HostedReviewCacheEntry<HostedReviewInfo>>
  getHostedReviewCreationEligibility: (
    args: HostedReviewCreationEligibilityArgs
  ) => Promise<HostedReviewCreationEligibility>
  createHostedReview: (
    repoPath: string,
    input: CreateHostedReviewStoreInput
  ) => Promise<CreateHostedReviewResult>
  createStackedHostedReview: (
    repoPath: string,
    input: CreateStackedHostedReviewStoreInput
  ) => Promise<CreateStackedHostedReviewResult>
  fetchHostedReviewForBranch: (
    repoPath: string,
    branch: string,
    options?: HostedReviewFetchOptions & LinkedReviewHints
  ) => Promise<HostedReviewInfo | null>
}

export const createHostedReviewSlice: StateCreator<AppState, [], [], HostedReviewSlice> = (
  set,
  get,
  store
) => {
  let pending: Promise<HostedReviewSlice> | null = null
  const load = (): Promise<HostedReviewSlice> => {
    pending ??= import('./hosted-review-actions-impl').then(({ createHostedReviewSlice: create }) =>
      create(set, get, store)
    )
    return pending
  }

  return {
    hostedReviewCache: {},
    getHostedReviewCreationEligibility: async (args) =>
      (await load()).getHostedReviewCreationEligibility(args),
    createHostedReview: async (repoPath, input) =>
      (await load()).createHostedReview(repoPath, input),
    createStackedHostedReview: async (repoPath, input) =>
      (await load()).createStackedHostedReview(repoPath, input),
    fetchHostedReviewForBranch: async (repoPath, branch, options) =>
      (await load()).fetchHostedReviewForBranch(repoPath, branch, options)
  }
}
