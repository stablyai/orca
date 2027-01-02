import { useState } from 'react'
import { toast } from 'sonner'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { Toaster } from '@/components/ui/sonner'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewReviewer,
  HostedReviewReviewerCandidates,
  HostedReviewReviewState
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import { PullRequestReviewersRow } from './pull-request-reviewers-row'

const REPO: Repo = {
  id: 'fixture-repo',
  path: '/fixture/acme-web',
  displayName: 'acme-web',
  badgeColor: '#737373',
  addedAt: 0
}
const GITHUB_TARGET = {
  provider: 'github',
  prRepo: { host: 'github.com', owner: 'acme', repo: 'acme-web' }
} as const
const GITLAB_TARGET = {
  provider: 'gitlab',
  projectRef: { host: 'gitlab.example', path: 'acme/web' }
} as const
const picture = (login: string, color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="${color}"/><text x="10" y="13.5" font-size="10" font-weight="600" font-family="sans-serif" text-anchor="middle" fill="#fff">${login[0]}</text></svg>`)}`
const person = (login: string, color: string, state: HostedReviewReviewState | null) => ({
  kind: 'user' as const,
  login,
  avatarUrl: picture(login, color),
  requested: state === null,
  state
})
const team = (slug: string) => ({ slug, combinedSlug: `acme/${slug}` })

const V48 = [
  person('long-handle-contributor-28ch', '#0ea5e9', 'APPROVED'),
  person('another-very-long-reviewer-name', '#10b981', null),
  person('release-automation-reviewer-bot', '#f97316', 'COMMENTED'),
  person('style-review-bot', '#ea580c', 'COMMENTED')
]
const MIXED: HostedReviewReviewer[] = [
  ...V48.slice(0, 2),
  person('priya-n', '#e11d48', 'CHANGES_REQUESTED'),
  person('sam-ortega', '#6366f1', 'DISMISSED'),
  { kind: 'team', ...team('mobile-team'), requested: true, state: null }
]
const MANY = Array.from({ length: 14 }, (_, index) => {
  const { login, avatarUrl, state } = V48[index % V48.length]
  return { ...person(`${login}-${index + 1}`, '', state), avatarUrl }
})
const CHOICES: HostedReviewReviewerCandidates = {
  users: [...V48, person('priya-n', '#e11d48', null), person('sam-ortega', '#6366f1', null)],
  teams: [team('mobile-team'), team('orca-maintainers')]
}
const never = (): Promise<never> => new Promise(() => {})
const loaded = (data: HostedReviewReviewer[]): SidebarDetailState<HostedReviewReviewer[]> => ({
  status: 'loaded',
  data,
  empty: data.length === 0
})

type State = {
  reviewers?: SidebarDetailState<HostedReviewReviewer[]>
  canEdit?: boolean
  gitlab?: 'one' | 'many'
  choices?: Partial<HostedReviewReviewerCandidates> | 'fails' | 'pending'
  save?: 'ok' | 'fails' | 'pending'
}

function stubProvider({ choices = {}, save = 'ok' }: State): void {
  Reflect.set(window.api.runtime, 'call', () =>
    choices === 'pending'
      ? never()
      : choices === 'fails'
        ? Promise.reject(new Error('GitHub rate limit reached.'))
        : Promise.resolve({ ok: true, result: { ...CHOICES, ...choices } })
  )
  const error = 'HTTP 502'
  const write = (): Promise<unknown> =>
    save === 'pending' ? never() : Promise.resolve({ ok: save === 'ok', error })
  Reflect.set(window.api.gh, 'notifyWorkItemMutated', () => Promise.resolve())
  Reflect.set(window.api.gh, 'requestPRReviewers', write)
  Reflect.set(window.api.gh, 'removePRReviewers', write)
}

// A held or refused save stays with its review, so each fixture shows its own.
let reviews = 0

function Panel({ reviewers = loaded(V48), canEdit = true, gitlab }: State): React.JSX.Element {
  const [number] = useState(() => ++reviews)
  const [shown, setShown] = useState(reviewers)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  return (
    <div ref={setPanel} className="bg-sidebar px-3 py-4">
      <PullRequestReviewersRow
        reviewKey={`fixture-${number}`}
        repo={REPO}
        target={{ ...(gitlab ? GITLAB_TARGET : GITHUB_TARGET), number }}
        author="morgan-d"
        reviewers={shown}
        canEdit={canEdit}
        allowsMultiple={gitlab !== 'one'}
        boundary={panel?.parentElement ?? null}
        readAt={0}
        onChanged={() => {}}
        onReload={() => setShown((current) => (current.status === 'error' ? loaded(V48) : current))}
      />
    </div>
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))

async function clickEdit(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLElement>('[aria-label="Edit reviewers"]')?.click()
  await settle()
}

async function pick(frame: HTMLElement, key: string): Promise<void> {
  await clickEdit(frame)
  document.querySelector<HTMLElement>(`[cmdk-item][data-value="${key}"]`)?.click()
  await settle()
}

/** Types into the open list's search field. */
async function search(frame: HTMLElement): Promise<void> {
  await clickEdit(frame)
  const field = document.querySelector<HTMLInputElement>('[cmdk-input]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '@bot')
  field?.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

const pickTeam = (frame: HTMLElement): Promise<void> => pick(frame, 'team:acme/mobile-team')

const pickThenClose = (frame: HTMLElement): Promise<void> =>
  pickTeam(frame).then(() => clickEdit(frame))

/** One panel per sidebar width, narrowest first. */
const atEveryWidth = (state: State = {}): ComponentFixture =>
  defineFixture({
    width: 832,
    render: () => (
      <div className="flex flex-col gap-4">
        {[220, 260, 350, 420, 500, 800].map((width) => (
          <div key={width} style={{ width }}>
            <Panel {...state} />
          </div>
        ))}
      </div>
    )
  })

// A toast sits in the window's corner, outside the picture, so it moves into the frame.
async function pickRefused(frame: HTMLElement): Promise<void> {
  toast.dismiss()
  await pickThenClose(frame)
  const toaster = document.querySelector<HTMLElement>('[data-sonner-toaster]')
  if (!toaster?.querySelector('[data-sonner-toast]')) {
    throw new Error('The refused save showed no toast')
  }
  toaster.style.position = 'absolute'
  await settle()
}

// Against the window's right edge, where the real sidebar limits the list.
const pickerAt = (
  width: number,
  state: State = {},
  interact: ComponentFixture['interact'] = clickEdit
): ComponentFixture =>
  defineFixture({
    width: 1280,
    setup: () => stubProvider(state),
    render: () => (
      <div className="relative -mr-4 ml-auto h-112 bg-sidebar" style={{ width }}>
        <Panel {...state} />
        <Toaster />
      </div>
    ),
    interact
  })

const EMPTY = { reviewers: loaded([]) }
// GitLab reviewers stay requested after they review.
const GITLAB = {
  gitlab: 'many',
  reviewers: loaded(V48.map((reviewer) => ({ ...reviewer, id: 1, requested: true }))),
  choices: { teams: null }
} as const
const ONE = { gitlab: 'one', reviewers: loaded(V48.slice(1, 2)), choices: { teams: null } } as const

export const some = atEveryWidth()
export const none = atEveryWidth(EMPTY)
export const approved = atEveryWidth({ reviewers: loaded(MIXED.slice(0, 1)) })
export const waiting = atEveryWidth({ reviewers: loaded(MIXED.slice(1, 2)) })
export const changesRequested = atEveryWidth({ reviewers: loaded(MIXED.slice(2, 3)) })
export const teamOnly = atEveryWidth({ reviewers: loaded(MIXED.slice(4)) })
export const many = atEveryWidth({ reviewers: loaded(MANY) })
export const readOnly = atEveryWidth({ reviewers: loaded(MIXED), canEdit: false })
export const readOnlyNone = atEveryWidth({ ...EMPTY, canEdit: false })
export const gitlab = atEveryWidth(GITLAB)
export const loading = atEveryWidth({ reviewers: { status: 'loading' } })
export const failed = atEveryWidth({
  reviewers: { status: 'error', message: 'GitHub rate limit reached.' }
})
export const picker220 = pickerAt(220)
export const picker350 = pickerAt(350)
export const picker500 = pickerAt(500)
export const searching220 = pickerAt(220, {}, search)
export const searching350 = pickerAt(350, {}, search)
export const searching500 = pickerAt(500, {}, search)
export const saving220 = pickerAt(220, { save: 'pending' }, pickThenClose)
export const saving350 = pickerAt(350, { save: 'pending' }, pickThenClose)
export const saving500 = pickerAt(500, { save: 'pending' }, pickThenClose)
export const refused220 = pickerAt(220, { save: 'fails' }, pickRefused)
export const refused350 = pickerAt(350, { save: 'fails' }, pickRefused)
export const refused500 = pickerAt(500, { save: 'fails' }, pickRefused)
export const pickerGitlab220 = pickerAt(220, GITLAB)
export const pickerGitlab350 = pickerAt(350, GITLAB)
export const pickerGitlab500 = pickerAt(500, GITLAB)
export const pickerGitlabOne = pickerAt(350, ONE)
export const pickerAskedAgain = pickerAt(500, {}, (frame) =>
  pick(frame, 'user:long-handle-contributor-28ch')
)
export const pickerNoTeams = pickerAt(350, { choices: { teams: null } })
export const pickerLoading = pickerAt(350, { choices: 'pending' })
export const pickerFailed = pickerAt(350, { choices: 'fails' })
export const pickerEmpty = pickerAt(350, { ...EMPTY, choices: { users: [], teams: [] } })
