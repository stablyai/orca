import { useRef, useState } from 'react'
import { ChevronDown, GitPullRequest } from 'lucide-react'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { Repo } from '#shared/repository/repo-types'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import type { Worktree } from '#shared/worktree/types'
import { defineFixture, type ComponentFixture } from '@/component-fixtures/component-fixture'
import { useHostedReviewActionModel } from '@/components/right-sidebar/hosted-review/provider-actions/HostedReviewActions'
import { useHostedReviewActionState } from '@/components/right-sidebar/hosted-review/provider-actions/use-hosted-review-action-state'
import type { HostedReviewActionInfo } from '@/components/right-sidebar/hosted-review/provider-actions/use-hosted-review-actions'
import { usePullRequestHeaderActions } from '@/components/right-sidebar/hosted-review/provider-actions/use-pull-request-header-actions'
import { PullRequestSidebarHeader } from './pull-request-sidebar-header'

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
const TITLE =
  'Move the pull request sidebar onto a shared property grid with inline header actions, compact activity and reviewer picker'
const HEAD = 'feature/pull-request-sidebar-property-grid-with-inline-actions'
const AVATAR =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Crect width='20' height='20' fill='%238b5cf6'/%3E%3C/svg%3E"
const DETACHED = getWorktreeGitIdentityDisplay({ head: 'abc1234def' })
const CREATED_AT = new Date(Date.now() - 2 * 86_400_000).toISOString()
const noop = (): void => {}

type State = {
  review?: Partial<HostedReviewActionInfo>
  failing?: boolean
  title?: string
  author?: string
  head?: string
  base?: string
  detached?: boolean
  refreshing?: boolean
  editing?: boolean
  picker?: boolean
  unlinked?: boolean
}

function Header({ panel, ...state }: State & { panel: HTMLElement | null }): React.JSX.Element {
  const title = state.title ?? TITLE
  const [draft, setDraft] = useState(title)
  const [editing, setEditing] = useState(state.editing ?? false)
  const inputRef = useRef<HTMLInputElement>(null)
  const info: HostedReviewActionInfo = {
    provider: 'github',
    number: 12345,
    state: 'open',
    status: 'success',
    mergeable: 'MERGEABLE',
    ...state.review
  }
  const actions = useHostedReviewActionModel({
    review: info,
    githubPR: null,
    repo: REPO,
    worktree: WORKTREE,
    actionState: useHostedReviewActionState('fixture'),
    onRefreshReview: async () => true
  })
  const agent = { busy: false, run: noop }
  const header = usePullRequestHeaderActions({
    review: info,
    actions,
    access: ACCESS,
    blockers: {
      conflicts: info.mergeable === 'CONFLICTING' ? agent : null,
      failingChecks: state.failing ? agent : null,
      openThreads: null,
      checkedOut: true,
      hasOtherOpenReview: false
    }
  })
  return (
    <PullRequestSidebarHeader
      review={{ ...info, title, url: 'https://example.com/acme/web/pull/12345' }}
      author={{ login: state.author ?? 'MorganDelacroix', avatarUrl: AVATAR }}
      createdAt={CREATED_AT}
      headBranch={state.head ?? HEAD}
      baseBranch={state.base ?? 'main'}
      detachedHead={state.detached && DETACHED?.kind === 'detached' ? DETACHED : null}
      pickerSlot={
        state.picker && (
          <Button variant="outline" size="sm">
            <GitPullRequest className="text-status-success" />
            acme-web #12345
            <ChevronDown />
          </Button>
        )
      }
      titleEdit={{
        editingTitle: editing,
        titleDraft: draft,
        titleSaving: false,
        setTitleDraft: setDraft,
        handleStartEdit: () => setEditing(true),
        handleCancelEdit: () => setEditing(false),
        handleSaveTitle: async () => setEditing(false),
        handleTitleKeyDown: (event) => {
          if (event.key === 'Escape') {
            setEditing(false)
          }
        }
      }}
      titleInputRef={inputRef}
      isRefreshing={state.refreshing ?? false}
      onRefresh={noop}
      onOpen={noop}
      modifierHintDestination={null}
      links={{
        canUnlink: !state.unlinked,
        canLinkAnother: true,
        onUnlink: noop,
        onLinkAnother: noop
      }}
      actions={header}
      boundary={panel}
    />
  )
}

function Panel({ states, tall }: { states: State[]; tall: boolean }): React.JSX.Element {
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  return (
    <div
      ref={setPanel}
      className={cn('@container divide-y divide-border bg-sidebar', tall && 'min-h-72')}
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
  interact?: ComponentFixture['interact'],
  options?: { setup?: ComponentFixture['setup']; tall?: boolean }
): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    setup: options?.setup,
    interact,
    render: () => (
      <ConfirmationDialogProvider>
        <Panel states={states} tall={options?.tall ?? Boolean(interact)} />
      </ConfirmationDialogProvider>
    )
  })

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 500))
const openMenu: ComponentFixture['interact'] = async (frame) => {
  const press = { button: 0, bubbles: true }
  frame.querySelector('[aria-haspopup=menu]')?.dispatchEvent(new PointerEvent('pointerdown', press))
  await settle()
}
const focusPencil: ComponentFixture['interact'] = async (frame) => {
  const visibly = { preventScroll: true, focusVisible: true }
  frame.querySelector<HTMLElement>('[aria-label="Edit title"]')?.focus(visibly)
  await settle()
}
const stubFailedMerge: ComponentFixture['setup'] = () => {
  window.api.gh.mergePR = async () => ({
    ok: false,
    error: 'Pull Request is not mergeable: required status check "ci/build" has not succeeded.'
  })
}
const clickMerge: ComponentFixture['interact'] = async (frame) => {
  frame.querySelector<HTMLButtonElement>('[data-size=sidebar-primary]')?.click()
  await settle()
}

const OPEN: State = {}
const DRAFT: State = { review: { state: 'draft' } }
const FAILING: State = { failing: true, review: { status: 'failure' } }
const CONFLICTS: State = { review: { mergeable: 'CONFLICTING' } }
const MERGED: State = { review: { state: 'merged' } }
const CLOSED: State = { review: { state: 'closed' } }
const REFRESHING: State = { refreshing: true }
const EDITING: State = { editing: true }
const PICKER: State = { picker: true }
const DETACHED_HEAD: State = { detached: true }
const LONG_NAMES: State = {
  title: `${TITLE} without_any_break_in_this_very_long_identifier_name_here`,
  author: 'a-very-long-account-name-that-cannot-fit-a-narrow-panel',
  base: 'release/2026-12-hotfixes-for-billing-and-settings'
}
const GITLAB: State = { review: { provider: 'gitlab' }, title: 'Fix login', head: 'fix/login' }
const STATES = [OPEN, DRAFT, FAILING, CONFLICTS, MERGED, CLOSED]
const VARIANTS = [REFRESHING, EDITING, PICKER, DETACHED_HEAD, LONG_NAMES, GITLAB]

export const states220 = at(220, STATES)
export const states260 = at(260, STATES)
export const states350 = at(350, STATES)
export const states420 = at(420, STATES)
export const states800 = at(800, STATES)
export const variants220 = at(220, VARIANTS)
export const variants260 = at(260, VARIANTS)
export const variants350 = at(350, VARIANTS)
export const variants420 = at(420, VARIANTS)
export const variants800 = at(800, VARIANTS)
export const menu220 = at(220, [OPEN], openMenu)
export const menu260 = at(260, [OPEN], openMenu)
export const menu350 = at(350, [OPEN], openMenu)
export const menu420 = at(420, [OPEN], openMenu)
export const menu800 = at(800, [OPEN], openMenu)
export const refreshingMenu220 = at(220, [{ refreshing: true, unlinked: true }], openMenu)
export const pencil220 = at(220, [OPEN], focusPencil)
export const pencil260 = at(260, [OPEN], focusPencil)
export const pencil350 = at(350, [OPEN], focusPencil)
export const pencil420 = at(420, [OPEN], focusPencil)
export const pencil800 = at(800, [OPEN], focusPencil)
export const open350 = at(350, [OPEN])
export const failedMerge220 = at(220, [OPEN], clickMerge, { setup: stubFailedMerge, tall: false })
export const failedMerge350 = at(350, [OPEN], clickMerge, { setup: stubFailedMerge, tall: false })
