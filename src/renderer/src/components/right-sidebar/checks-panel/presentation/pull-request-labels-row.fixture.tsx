import { useState } from 'react'
import { toast } from 'sonner'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { Toaster } from '@/components/ui/sonner'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import { PullRequestLabelsRow } from './pull-request-labels-row'

const FEW: HostedReviewLabel[] = [
  { name: 'experimental', color: 'a855f7' },
  { name: 'area: native-chat', color: '0ea5e9' },
  { name: 'needs-design-review', color: 'f59e0b' }
]
const LONG: HostedReviewLabel[] = [
  { name: 'waiting-for-a-reply-from-the-person-who-reported-it', color: 'fbca04' },
  { name: 'area: settings / accounts / sign in with another provider', color: '0ea5e9' }
]
const OTHERS: HostedReviewLabel[] = [
  { name: 'enhancement', color: '22c55e' },
  { name: 'needs-review', color: 'ef4444' },
  { name: 'good first issue', color: 'ededed' },
  { name: 'blocked', color: '000000' }
]
const SCOPED: HostedReviewLabel[] = [
  { name: 'priority::high', color: 'd9534f' },
  { name: 'workflow::in review', color: '428bca' },
  { name: 'priority::low', color: '5cb85c' }
]
const REPO: Repo = {
  id: 'fixture-repo',
  path: '/fixture/acme-web',
  displayName: 'acme-web',
  badgeColor: '#737373',
  addedAt: 0
}
// A held save stays with its review, so each fixture shows its own.
let reviews = 0
const never = (): Promise<never> => new Promise(() => {})
const loaded = (data: HostedReviewLabel[]): SidebarDetailState<HostedReviewLabel[]> => ({
  status: 'loaded',
  data,
  empty: data.length === 0
})

type State = {
  labels?: SidebarDetailState<HostedReviewLabel[]>
  canEdit?: boolean
  gitlab?: boolean
  choices?: HostedReviewLabel[] | 'fails' | 'pending'
  save?: 'ok' | 'fails' | 'pending'
}

function stubProvider({ choices = [...FEW, ...OTHERS, ...LONG], save = 'ok' }: State): void {
  Reflect.set(window.api.runtime, 'call', () =>
    choices === 'pending'
      ? never()
      : choices === 'fails'
        ? Promise.reject(new Error('GitHub rate limit reached.'))
        : Promise.resolve({ ok: true, result: choices })
  )
  Reflect.set(window.api.gh, 'notifyWorkItemMutated', () => Promise.resolve())
  Reflect.set(window.api.gh, 'updateIssue', () =>
    save === 'pending' ? never() : Promise.resolve({ ok: save === 'ok', error: 'HTTP 502' })
  )
}

const GITHUB_TARGET = {
  provider: 'github',
  prRepo: { host: 'github.com', owner: 'acme', repo: 'web' }
} as const
const GITLAB_TARGET = {
  provider: 'gitlab',
  projectRef: { host: 'gitlab.com', path: 'acme/web' }
} as const

function Panel({ labels: initial = loaded(FEW), canEdit = true, gitlab }: State) {
  const [labels, setLabels] = useState(initial)
  const [number] = useState(() => ++reviews)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  return (
    <div ref={setPanel} className="bg-sidebar px-3 py-4">
      <PullRequestLabelsRow
        reviewKey={`fixture-${number}`}
        repo={REPO}
        target={{ ...(gitlab ? GITLAB_TARGET : GITHUB_TARGET), number }}
        labels={labels}
        canEdit={canEdit}
        boundary={panel?.parentElement ?? null}
        setLabels={(next) => setLabels(loaded(next))}
        readAt={0}
        onChanged={() => {}}
        onReload={() => setLabels((now) => (now.status === 'error' ? loaded(FEW) : now))}
      />
    </div>
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))

async function openPicker(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLElement>('[aria-label="Edit labels"]')?.click()
  await settle()
}

async function search(frame: HTMLElement): Promise<void> {
  await openPicker(frame)
  const field = document.querySelector<HTMLInputElement>('[cmdk-input]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'need')
  field?.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

async function pickThenClose(frame: HTMLElement): Promise<void> {
  await openPicker(frame)
  document.querySelector<HTMLElement>('[cmdk-item][data-value="enhancement"]')?.click()
  await settle()
  await openPicker(frame)
}

// The list was read once; opening it again fails to read a newer one.
async function reopenWhenReadsFail(frame: HTMLElement): Promise<void> {
  await openPicker(frame)
  stubProvider({ choices: 'fails' })
  await openPicker(frame)
  await openPicker(frame)
}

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

const atEveryWidth = (state: State = {}): ComponentFixture =>
  defineFixture({
    width: 532,
    render: () =>
      [220, 350, 500].map((width) => (
        <div key={width} className="mb-4" style={{ width }}>
          <Panel {...state} />
        </div>
      ))
  })

// Against the window's right edge, where the real sidebar limits the list.
const pickerAt = (
  width: number,
  state: State = {},
  interact: ComponentFixture['interact'] = openPicker
): ComponentFixture =>
  defineFixture({
    width: 1280,
    setup: () => stubProvider(state),
    render: () => (
      <div className="-mr-4 ml-auto relative h-96 bg-sidebar" style={{ width }}>
        <Panel {...state} />
        <Toaster />
      </div>
    ),
    interact
  })

const GITLAB = { labels: loaded(SCOPED.slice(0, 2)), gitlab: true, choices: [...SCOPED, ...FEW] }

export const none = atEveryWidth({ labels: loaded([]) })
export const one = atEveryWidth({ labels: loaded(FEW.slice(0, 1)) })
export const few = atEveryWidth()
export const many = atEveryWidth({ labels: loaded([...FEW, ...OTHERS]) })
export const long = atEveryWidth({ labels: loaded(LONG) })
export const readOnly = atEveryWidth({ canEdit: false })
export const readOnlyNone = atEveryWidth({ labels: loaded([]), canEdit: false })
export const loading = atEveryWidth({ labels: { status: 'loading' } })
export const failed = atEveryWidth({
  labels: { status: 'error', message: 'GitHub rate limit reached.' }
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
export const gitlab350 = pickerAt(350, GITLAB)
export const pickerLoading = pickerAt(350, { choices: 'pending' })
export const pickerFailed = pickerAt(350, { choices: 'fails' })
export const pickerReadAgainFailed = pickerAt(350, {}, reopenWhenReadsFail)
export const pickerEmpty = pickerAt(350, { labels: loaded([]), choices: [] })
