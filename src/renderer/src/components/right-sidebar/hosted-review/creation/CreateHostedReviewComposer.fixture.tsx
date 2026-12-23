import { useState } from 'react'
import type { HostedReviewProvider } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CreateHostedReviewComposer } from './CreateHostedReviewComposer'
import { hostedReviewCreateFailureMessage } from '../provider-actions/hosted-review-create-failure-copy'

// The right sidebar's minimum width, so the narrowest layout is the one reviewed.
const NARROWEST_SIDEBAR_WIDTH = 220

type Phase = 'generating' | 'generating-before-create' | 'creating' | 'done' | 'error'

function ComposerState({
  phase,
  createError = phase === 'error'
    ? 'Could not create the review. Check your connection and retry.'
    : null,
  provider = 'github',
  collapsible = false,
  initiallyCollapsed = false
}: {
  phase: Phase
  provider?: HostedReviewProvider
  collapsible?: boolean
  initiallyCollapsed?: boolean
  createError?: string | null
}): React.JSX.Element {
  const generating = phase === 'generating' || phase === 'generating-before-create'
  const filled = phase === 'creating' || phase === 'done' || phase === 'error'
  const [collapsed, setCollapsed] = useState(initiallyCollapsed)
  const [title, setTitle] = useState(filled ? 'Add sample cards to the sidebar' : 'Sample cards')
  const [body, setBody] = useState(
    filled
      ? 'Adds a card for each sample with its status and last activity.\n\n- New SampleCard component\n- Sidebar uses cards when there is room'
      : ''
  )
  return (
    <CreateHostedReviewComposer
      provider={provider}
      collapsed={collapsed}
      onCollapsedChange={collapsible ? setCollapsed : undefined}
      branch="feature/sample-cards"
      base="main"
      setBase={() => {}}
      repoDefaultBase="main"
      title={title}
      setTitle={setTitle}
      body={body}
      setBody={setBody}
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

export const collapsedGitLab = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="done" provider="gitlab" collapsible initiallyCollapsed />
})

export const expandedGitLab = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="done" provider="gitlab" collapsible />
})

export const collapsedGenerating = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="generating" collapsible initiallyCollapsed />
})

export const collapsedCreating = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="creating" collapsible initiallyCollapsed />
})

export const collapsedError = defineFixture({
  width: NARROWEST_SIDEBAR_WIDTH,
  render: () => <ComposerState phase="error" collapsible initiallyCollapsed />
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
