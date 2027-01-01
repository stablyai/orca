import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { PRConflictSummary, PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { useHostedReviewActionModel } from './HostedReviewActions'
import { PullRequestPrimaryButton } from './pull-request-primary-button'
import type { PullRequestStatusAccess } from './pull-request-status-change'
import { useHostedReviewActionState } from './use-hosted-review-action-state'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'
import { usePullRequestHeaderActions } from './use-pull-request-header-actions'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const REPO: Repo = {
  id: 'fixture-repo',
  path: '/fixture/acme-web',
  displayName: 'acme-web',
  badgeColor: '#737373',
  addedAt: 0
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions read only these two fields.
const WORKTREE = { id: 'fixture-worktree', isMainWorktree: false } as Worktree
const ACCESS = { canClose: true, canReopen: true, canChangeDraft: true }
const CONFLICTS: PRConflictSummary = {
  baseRef: 'main',
  baseCommit: 'abc1234',
  commitsBehind: 12,
  files: [
    'src/renderer/src/components/right-sidebar/checks-panel/presentation/pull-request-sidebar-header.tsx',
    'src/renderer/src/components/right-sidebar/checks-panel/presentation/pull-request-properties.tsx'
  ]
}

type State = {
  review?: Partial<HostedReviewActionInfo>
  conflictSummary?: PRConflictSummary
  failing?: boolean
  threads?: boolean
  checkedOut?: boolean
  access?: PullRequestStatusAccess | null
}

function Header({
  review,
  conflictSummary,
  failing,
  threads,
  checkedOut,
  access,
  panel
}: State & { panel: HTMLElement | null }): React.JSX.Element {
  const info: HostedReviewActionInfo = {
    provider: 'github',
    number: 12345,
    state: 'open',
    status: 'success',
    mergeable: 'MERGEABLE',
    ...review
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only conflictSummary is read from it.
  const githubPR = (conflictSummary ? { conflictSummary } : null) as PRInfo | null
  const actions = useHostedReviewActionModel({
    review: info,
    githubPR,
    repo: REPO,
    worktree: WORKTREE,
    actionState: useHostedReviewActionState('fixture'),
    onRefreshReview: async () => true
  })
  const agent = { busy: false, run: () => {} }
  const header = usePullRequestHeaderActions({
    review: info,
    githubPR,
    actions,
    access: access === undefined ? ACCESS : access,
    blockers: {
      conflicts: info.mergeable === 'CONFLICTING' ? agent : null,
      failingChecks: failing ? agent : null,
      openThreads: threads ? agent : null,
      checkedOut: checkedOut ?? true,
      hasOtherOpenReview: false
    }
  })
  return (
    <div className="flex flex-wrap items-center gap-2 p-3 text-[13px]">
      <span className="text-muted-foreground">
        {info.provider === 'gitlab' ? '!' : '#'}
        {info.number}
      </span>
      <span className="grow-[99999]" />
      <Button variant="ghost" size="icon-sm" aria-label="More">
        <MoreHorizontal />
      </Button>
      <PullRequestPrimaryButton
        header={header}
        reviewLabel={actions.reviewLabel}
        boundary={panel}
        className="flex-[1_0_auto]"
      />
    </div>
  )
}

function Panel({ states, tall }: { states: State[]; tall: boolean }): React.JSX.Element {
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  return (
    <div
      ref={setPanel}
      className={cn('@container divide-y divide-border bg-sidebar', tall && 'h-72')}
    >
      {states.map((state) => (
        <Header key={JSON.stringify(state)} {...state} panel={panel} />
      ))}
    </div>
  )
}

const at = (
  width: number,
  states: State[],
  interact?: ComponentFixture['interact']
): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    interact,
    render: () => (
      <ConfirmationDialogProvider>
        <Panel states={states} tall={Boolean(interact)} />
      </ConfirmationDialogProvider>
    )
  })

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 500))
const openMenu: ComponentFixture['interact'] = async (frame) => {
  const press = { button: 0, bubbles: true }
  frame.querySelector('[aria-haspopup=menu]')?.dispatchEvent(new PointerEvent('pointerdown', press))
  await settle()
}
// Keyboard focus shows the same tooltip as hover.
const focusPrimary: ComponentFixture['interact'] = async (frame) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  const visibly = { preventScroll: true, focusVisible: true }
  frame.querySelector<HTMLElement>('[data-size=sidebar-primary]')?.focus(visibly)
  await settle()
}

const MERGE: State = {}
const BLOCKED: State = { review: { mergeStateStatus: 'BLOCKED', autoMergeAllowed: false } }
const AUTO: State = { review: { mergeStateStatus: 'BLOCKED', autoMergeAllowed: true } }
const FIX: State = { failing: true, review: { status: 'failure' } }
const CONFLICT: State = { review: { mergeable: 'CONFLICTING' }, conflictSummary: CONFLICTS }
const DRAFT: State = { review: { state: 'draft' } }
const THREADS: State = { threads: true, review: { reviewDecision: 'CHANGES_REQUESTED' } }
const QUEUE: State = {
  review: { mergeQueueRequired: true, autoMergeEnabled: true, autoMergeAllowed: true }
}
const CLOSED: State = { review: { state: 'closed' } }
const CLOSED_MR: State = { review: { state: 'closed', provider: 'gitlab' } }
const MERGED: State = { review: { state: 'merged' } }
const FIX_ELSEWHERE: State = { ...FIX, checkedOut: false }
const CONFLICT_ELSEWHERE: State = { ...CONFLICT, checkedOut: false }
const READING: State = { ...DRAFT, access: null }
const DENIED: State = {
  ...DRAFT,
  access: { canClose: false, canReopen: false, canChangeDraft: false }
}
const ALL = [
  MERGE,
  BLOCKED,
  AUTO,
  FIX,
  CONFLICT,
  DRAFT,
  THREADS,
  QUEUE,
  CLOSED,
  CLOSED_MR,
  MERGED,
  FIX_ELSEWHERE,
  CONFLICT_ELSEWHERE,
  READING,
  DENIED
]

export const states220 = at(220, ALL)
export const states260 = at(260, ALL)
export const states350 = at(350, ALL)
export const states420 = at(420, ALL)
export const states800 = at(800, ALL)
export const mergeMenu220 = at(220, [MERGE], openMenu)
export const mergeMenu260 = at(260, [MERGE], openMenu)
export const mergeMenu350 = at(350, [MERGE], openMenu)
export const mergeMenu420 = at(420, [MERGE], openMenu)
export const mergeMenu800 = at(800, [MERGE], openMenu)
export const fixMenu220 = at(220, [FIX], openMenu)
export const fixMenu260 = at(260, [FIX], openMenu)
export const fixMenu350 = at(350, [FIX], openMenu)
export const fixMenu420 = at(420, [FIX], openMenu)
export const fixMenu800 = at(800, [FIX], openMenu)
export const conflictMenu220 = at(220, [CONFLICT], openMenu)
export const conflictMenu260 = at(260, [CONFLICT], openMenu)
export const conflictMenu350 = at(350, [CONFLICT], openMenu)
export const conflictMenu420 = at(420, [CONFLICT], openMenu)
export const conflictMenu800 = at(800, [CONFLICT], openMenu)
export const draftMenu220 = at(220, [DRAFT], openMenu)
export const draftMenu260 = at(260, [DRAFT], openMenu)
export const draftMenu350 = at(350, [DRAFT], openMenu)
export const draftMenu420 = at(420, [DRAFT], openMenu)
export const draftMenu800 = at(800, [DRAFT], openMenu)
export const mergeBlocked220 = at(220, [BLOCKED], focusPrimary)
export const mergeBlocked260 = at(260, [BLOCKED], focusPrimary)
export const mergeBlocked350 = at(350, [BLOCKED], focusPrimary)
export const mergeBlocked420 = at(420, [BLOCKED], focusPrimary)
export const mergeBlocked800 = at(800, [BLOCKED], focusPrimary)
export const conflictFiles220 = at(220, [CONFLICT], focusPrimary)
export const conflictFiles260 = at(260, [CONFLICT], focusPrimary)
export const conflictFiles350 = at(350, [CONFLICT], focusPrimary)
export const conflictFiles420 = at(420, [CONFLICT], focusPrimary)
export const conflictFiles800 = at(800, [CONFLICT], focusPrimary)
export const fixElsewhere220 = at(220, [FIX_ELSEWHERE], focusPrimary)
export const fixElsewhere260 = at(260, [FIX_ELSEWHERE], focusPrimary)
export const fixElsewhere350 = at(350, [FIX_ELSEWHERE], focusPrimary)
export const fixElsewhere420 = at(420, [FIX_ELSEWHERE], focusPrimary)
export const fixElsewhere800 = at(800, [FIX_ELSEWHERE], focusPrimary)
export const conflictElsewhere220 = at(220, [CONFLICT_ELSEWHERE], focusPrimary)
export const conflictElsewhere350 = at(350, [CONFLICT_ELSEWHERE], focusPrimary)
export const autoMenu220 = at(220, [AUTO], openMenu)
export const queueMenu220 = at(220, [QUEUE], openMenu)
export const threadsMenu220 = at(220, [THREADS], openMenu)
