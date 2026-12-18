import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { refreshHostedReviewCard } from '@/store/slices/hosted-review/hosted-review-card-refresh'
import { BitbucketChecks } from './bitbucket-checks'
import type {
  HostedReviewInfo,
  HostedReviewForBranchArgs,
  HostedReviewForBranchReply
} from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../../../../shared/repository/repo-types'

export const refreshRepo: Repo = {
  id: 'refresh-fixture',
  path: '/seeded/project',
  displayName: 'Seeded project',
  badgeColor: '',
  addedAt: 1
}
export const refreshReview: HostedReviewInfo = {
  provider: 'bitbucket',
  number: 42,
  title: 'Improve build reporting',
  state: 'open',
  url: 'https://bitbucket.org/example/checks/pull-requests/42',
  status: 'failure',
  headSha: 'seeded-head',
  updatedAt: '',
  mergeable: 'UNKNOWN',
  bitbucketBuilds: {
    complete: true,
    values: [
      { id: 'unit', name: 'Unit tests', state: 'FAILED', url: 'https://example.com/build/1' }
    ]
  }
}
export const refreshKey = getHostedReviewCacheKey(
  refreshRepo.path,
  'feature',
  null,
  refreshRepo.id,
  null,
  null,
  true
)
const reportError = console.error

type Outcome =
  | 'different'
  | 'null'
  | 'throw'
  | 'cached'
  | 'provider'
  | 'build-unavailable'
  | 'changed-head'
  | 'partial'
  | 'empty'
  | 'missing-head'
  | 'missing-builds'

function Panel() {
  const entry = useAppStoreEntry('hostedReviewCache', refreshKey)
  return (
    <div className="min-h-64 bg-background text-foreground">
      {entry?.data ? (
        <BitbucketChecks
          review={entry.data}
          providerReadGeneration={entry.providerReadGeneration}
          onRefresh={() =>
            refreshHostedReviewCard(appStoreActions.fetchHostedReviewForBranch, {
              repoPath: refreshRepo.path,
              repoId: refreshRepo.id,
              branch: 'feature',
              repoOwnerExecutionHostId: 'local',
              userRefresh: true,
              linkedBitbucketPR: entry.data?.number,
              expectedReview: entry.data ?? undefined
            })
          }
        />
      ) : null}
    </div>
  )
}

function scenario(initial: Outcome, recovery?: 'cached' | 'provider') {
  let outcome = initial
  return defineFixture({
    width: 380,
    store: {
      repos: [refreshRepo],
      hostedReviewCache: {
        [refreshKey]: { data: refreshReview, fetchedAt: 1, providerReadGeneration: 0 }
      }
    },
    setup() {
      outcome = initial
      console.error = (message, ...details: unknown[]) => {
        if (message !== 'Failed to fetch hosted review:') {
          reportError(message, ...details)
        }
      }
      function forBranch(
        args: HostedReviewForBranchArgs & { reportReadOutcome?: false }
      ): Promise<HostedReviewInfo | null>
      function forBranch(args: HostedReviewForBranchArgs): Promise<HostedReviewForBranchReply>
      async function forBranch(
        args: HostedReviewForBranchArgs
      ): Promise<HostedReviewForBranchReply> {
        if (outcome === 'throw') {
          throw new Error('Seeded provider failure')
        }
        let review: HostedReviewInfo | null =
          outcome === 'null'
            ? null
            : outcome === 'different'
              ? {
                  ...refreshReview,
                  number: 99,
                  title: 'Another pull request',
                  url: 'https://bitbucket.org/example/checks/pull-requests/99'
                }
              : {
                  ...refreshReview,
                  status: 'success' as const,
                  bitbucketBuilds: {
                    complete: true,
                    values: [
                      {
                        id: 'unit',
                        name: 'Unit tests',
                        state: 'SUCCESSFUL' as const,
                        url: 'https://example.com/build/1'
                      }
                    ]
                  }
                }
        if (review && (outcome === 'build-unavailable' || outcome === 'changed-head')) {
          review = {
            ...review,
            title: 'Metadata refreshed',
            headSha: outcome === 'changed-head' ? 'new-head' : refreshReview.headSha,
            status: 'neutral',
            bitbucketBuilds: { values: [], complete: false, readState: 'unavailable' }
          }
        }
        if (review && outcome === 'partial') {
          review = {
            ...review,
            status: 'pending',
            bitbucketBuilds: {
              complete: false,
              values: [
                { id: 'integration', name: 'Integration tests', state: 'INPROGRESS', url: null }
              ]
            }
          }
        }
        if (review && outcome === 'empty') {
          review = { ...review, status: 'neutral', bitbucketBuilds: { complete: true, values: [] } }
        }
        if (review && (outcome === 'missing-head' || outcome === 'missing-builds')) {
          review = {
            ...review,
            headSha: outcome === 'missing-head' ? undefined : review.headSha,
            status: 'neutral',
            bitbucketBuilds: undefined
          }
        }
        return args.reportReadOutcome
          ? { review, readOutcome: outcome === 'cached' ? 'cached' : 'provider' }
          : review
      }
      window.api.hostedReview = { ...window.api.hostedReview, forBranch }
    },
    render: () => <Panel />,
    async interact(frame) {
      frame.querySelector<HTMLButtonElement>('button')?.click()
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      if (recovery) {
        outcome = recovery
        await appStoreActions.fetchHostedReviewForBranch(refreshRepo.path, 'feature', {
          repoId: refreshRepo.id,
          force: true
        })
      }
    }
  })
}

export const differentReview = scenario('different')
export const unavailable = scenario('null')
export const failed = scenario('throw')
export const cachedAfterFailure = scenario('throw', 'cached')
export const providerRecovery = scenario('throw', 'provider')

export const firstPageFailure = scenario('build-unavailable')
export const firstPageCached = scenario('build-unavailable', 'cached')
export const firstPageRecovery = scenario('build-unavailable', 'provider')
export const changedHead = scenario('changed-head')
export const partialBuilds = scenario('partial')
export const emptyBuilds = scenario('empty')

export const missingHead = scenario('missing-head')
export const missingBuilds = scenario('missing-builds')
export const missingHeadRecovery = scenario('missing-head', 'provider')
