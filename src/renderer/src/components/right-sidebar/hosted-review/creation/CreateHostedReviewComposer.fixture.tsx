import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CreateHostedReviewComposer } from './CreateHostedReviewComposer'
import { hostedReviewCreateFailureMessage } from '../provider-actions/hosted-review-create-failure-copy'

// The right sidebar's minimum width, so the narrowest layout is the one reviewed.
const NARROWEST_SIDEBAR_WIDTH = 220

type Phase = 'generating' | 'generating-before-create' | 'creating' | 'done'

function ComposerState({
  phase,
  createError = null
}: {
  phase: Phase
  createError?: string | null
}): React.JSX.Element {
  const generating = phase === 'generating' || phase === 'generating-before-create'
  const filled = phase === 'creating' || phase === 'done'
  return (
    <CreateHostedReviewComposer
      provider="github"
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
      draft={false}
      setDraft={() => {}}
      stackedCreationSupported={false}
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
