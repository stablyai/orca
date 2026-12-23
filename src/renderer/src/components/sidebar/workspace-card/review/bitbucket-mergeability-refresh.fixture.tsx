import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import {
  referenceRepo,
  referenceWorkspace,
  referenceReview
} from './workspace-reference-fixtures.test-support'
import {
  getWorktreeReviewCacheKeys,
  deriveWorktreeCardPrDisplay
} from './worktree-card-pr-derivation'
import { useWorkspaceReferenceDetails } from './use-workspace-reference-details'
import { WorktreeCardLinkedItemsSection } from './WorktreeCardLinkedItemsSection'

const repo = {
  ...referenceRepo,
  gitRemoteIdentity: {
    canonicalKey: 'bitbucket.org/seeded/widgets',
    remoteName: 'origin',
    remoteUrl: 'https://bitbucket.org/seeded/widgets.git'
  }
}
const workspace = {
  ...referenceWorkspace,
  linkedPR: null,
  linkedBitbucketPR: null,
  linkedItems: [
    {
      provider: 'github' as const,
      type: 'issue' as const,
      number: 7,
      title: 'Track checkout work',
      url: 'https://github.com/seeded/planning/issues/7'
    }
  ]
}
const initial = referenceReview(42, {
  provider: 'bitbucket',
  title: 'Update checkout',
  url: 'https://bitbucket.org/seeded/widgets/pull-requests/42',
  mergeable: 'UNKNOWN',
  bitbucketMergeability: { state: 'unknown', complete: false, checks: [] }
})
const updated = {
  ...initial,
  mergeable: 'MERGEABLE' as const,
  bitbucketMergeability: {
    state: 'clear' as const,
    complete: true,
    checks: [
      {
        type: 'pullrequest_state_check',
        label: 'pullrequest_state_check',
        status: 'PASSED',
        blocking: false,
        conflicts: false
      },
      {
        type: 'current_user_permission_check',
        label: 'current_user_permission_check',
        status: 'PASSED',
        blocking: false,
        conflicts: false
      },
      {
        type: 'git_mergeability_check',
        label: 'git_mergeability_check',
        status: 'PASSED',
        blocking: false,
        conflicts: false
      }
    ]
  }
}
const settings = getDefaultSettings('/seeded')
const { hostedReviewCacheKey } = getWorktreeReviewCacheKeys(workspace, repo, settings)
function Projection() {
  const entry = useAppStoreEntry('hostedReviewCache', hostedReviewCacheKey)
  const { prDisplay } = deriveWorktreeCardPrDisplay(workspace, entry, undefined)
  const details = useWorkspaceReferenceDetails(workspace, repo, prDisplay, false)
  return (
    <div className="bg-background p-3 text-foreground">
      <WorktreeCardLinkedItemsSection
        workspace={workspace}
        review={prDisplay}
        referenceDetails={details}
        showItems
      />
    </div>
  )
}
export const liveRefresh = defineFixture({
  width: 360,
  store: {
    settings,
    repos: [repo],
    hostedReviewCache: { [hostedReviewCacheKey]: { data: initial, fetchedAt: 1 } }
  },
  setup: () => {
    Reflect.set(window.api, 'hostedReview', {
      forBranch: async () => ({ review: updated, readOutcome: 'provider' })
    })
  },
  render: () => <Projection />,
  interact: async (frame) => {
    Array.from(frame.querySelectorAll('button'))
      .find((button) => button.textContent === 'Refresh mergeability')
      ?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})
