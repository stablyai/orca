import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CreateHostedReviewComposer } from './CreateHostedReviewComposer'
import { hostedReviewCreateFailureMessage } from '../provider-actions/hosted-review-create-failure-copy'
import {
  rejectUnconfirmedBitbucketDraftResult,
  relayedBitbucketDraftCreationError
} from '../../../../../../shared/source-control/hosted-review/bitbucket-draft-creation-safety'

// The right sidebar's minimum width, so the narrowest layout is the one reviewed.
const NARROWEST_SIDEBAR_WIDTH = 220

type Phase = 'generating' | 'generating-before-create' | 'creating' | 'done'

function ComposerState({
  phase,
  createError = null,
  bitbucket = false,
  bitbucketDraftCreationSupported = bitbucket,
  draft = false
}: {
  phase: Phase
  createError?: string | null
  bitbucket?: boolean
  bitbucketDraftCreationSupported?: boolean
  draft?: boolean
}): React.JSX.Element {
  const generating = phase === 'generating' || phase === 'generating-before-create'
  const filled = phase === 'creating' || phase === 'done'
  return (
    <CreateHostedReviewComposer
      provider={bitbucket ? 'bitbucket' : 'github'}
      branch="feature/sample-cards"
      base="main"
      setBase={() => {}}
      repoDefaultBase="main"
      title={filled ? 'Add sample cards to the sidebar' : 'Sample cards'}
      setTitle={() => {}}
      body={
        filled
          ? 'Adds a card for each sample with its status and last activity.\n\n- New SampleCard component\n- Sidebar uses cards when there is room'
          : ''
      }
      setBody={() => {}}
      draft={draft}
      setDraft={() => {}}
      stackedCreationSupported={false}
      bitbucketDraftCreationSupported={bitbucketDraftCreationSupported}
      stackParentReview={null}
      baseQuery=""
      setBaseQuery={() => {}}
      baseResults={[]}
      setBaseResults={() => {}}
      baseSearchPending={false}
      baseSearchError={null}
      aiGenerationEnabled
      generating={generating}
      generateDisabled={phase === 'creating'}
      generateError={null}
      createError={createError}
      // Generate-before-create holds isCreating through generation, like the source-control flow.
      isCreating={phase === 'generating-before-create' || phase === 'creating'}
      primaryAction={{ disabled: phase === 'creating', title: 'Create PR' }}
      dropdownItems={[{ kind: 'push', label: 'Push', title: 'Push', disabled: false }]}
      onGenerate={() => {}}
      onCancelGenerate={() => {}}
      onPrimaryAction={() => {}}
      onDropdownAction={() => {}}
    />
  )
}

export const generating = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="generating" />
})

export const generatingBeforeCreate = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="generating-before-create" />
})

export const creating = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="creating" />
})

export const done = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="done" />
})

const LONG_BASE =
  'release_billing_reconciliation_worker_ledger_snapshot_exports_2024_q3_hotfix_customer_invoices_backfill_rollup_staging'

// A create failure quoting a long base branch name wraps inside the sidebar.
export const longBaseBranchError = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => (
    <ComposerState
      phase="done"
      createError={hostedReviewCreateFailureMessage('base_not_on_remote', 'github', LONG_BASE)}
    />
  )
})

export const bitbucketDraft = defineFixture({
  width: 320,
  render: () => <ComposerState phase="done" bitbucket />
})

export const bitbucketDraftSelected = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="done" bitbucket draft />
})

export const bitbucketLegacyHost = defineFixture({
  width: 320,
  render: () => <ComposerState phase="done" bitbucket bitbucketDraftCreationSupported={false} />
})

export const bitbucketRetainedDraft = defineFixture({
  width: 320,
  render: () => (
    <ComposerState phase="done" bitbucket draft bitbucketDraftCreationSupported={false} />
  )
})

export const bitbucketRelayDraftRefusal = defineFixture({
  width: 320,
  render: () => (
    <ComposerState
      phase="done"
      bitbucket
      draft
      createError={relayedBitbucketDraftCreationError()}
    />
  )
})

export const bitbucketUnconfirmedExistingDraft = defineFixture({
  width: 320,
  render: () => (
    <ComposerState
      phase="done"
      bitbucket
      draft
      createError={
        rejectUnconfirmedBitbucketDraftResult(
          { provider: 'bitbucket', draft: true },
          {
            ok: false,
            error: 'A pull request already exists.',
            existingReview: { url: 'https://bitbucket.org/seeded/sample/pull-requests/17' }
          }
        ).error
      }
    />
  )
})
