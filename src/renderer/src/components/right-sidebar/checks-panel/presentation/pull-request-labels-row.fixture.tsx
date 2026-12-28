import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import type { SidebarDetailState } from '../review-data/pull-request-sidebar-detail-state'
import { PullRequestLabelsRow } from './pull-request-labels-row'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const FEW: HostedReviewLabel[] = [
  { name: 'experimental', color: 'a855f7' },
  { name: 'area: native-chat', color: '0ea5e9' },
  { name: 'needs-design-review', color: 'f59e0b' }
]
const OTHERS: HostedReviewLabel[] = [
  { name: 'enhancement', color: '22c55e' },
  { name: 'needs-review', color: 'ef4444' },
  { name: 'good first issue', color: 'ededed' },
  { name: 'blocked', color: '000000' },
  { name: 'waiting-for-a-reply-from-the-person-who-reported-it', color: 'fbca04' }
]
const REPO: Repo = {
  id: 'fixture-repo',
  path: '/fixture/acme-web',
  displayName: 'acme-web',
  badgeColor: '#737373',
  addedAt: 0
}
// A held or refused save stays with its review, so each fixture shows its own.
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
  choices?: 'ok' | 'none' | 'fails' | 'pending'
  save?: 'ok' | 'fails' | 'pending'
}

function stubProvider({ choices = 'ok', save = 'ok' }: State): void {
  Reflect.set(window.api.runtime, 'call', () =>
    choices === 'pending'
      ? never()
      : choices === 'fails'
        ? Promise.reject(new Error('GitHub rate limit reached.'))
        : Promise.resolve({ ok: true, result: choices === 'none' ? [] : [...FEW, ...OTHERS] })
  )
  Reflect.set(window.api.gh, 'notifyWorkItemMutated', () => Promise.resolve())
  Reflect.set(window.api.gh, 'updateIssue', () =>
    save === 'pending'
      ? never()
      : Promise.resolve(
          save === 'ok'
            ? { ok: true }
            : { ok: false, error: 'You need triage access to label this pull request.' }
        )
  )
}

function Panel({ labels: initial = loaded(FEW), canEdit = true }: State): React.JSX.Element {
  const [labels, setLabels] = useState(initial)
  const [number] = useState(() => ++reviews)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  return (
    <div ref={setPanel} className="bg-sidebar px-3 py-4">
      <PullRequestLabelsRow
        repo={REPO}
        target={{
          provider: 'github',
          number,
          prRepo: { host: 'github.com', owner: 'acme', repo: 'acme-web' }
        }}
        labels={labels}
        canEdit={canEdit}
        boundary={panel?.parentElement ?? null}
        setLabels={(next) => setLabels(loaded(next))}
        onReload={() =>
          setLabels((current) => (current.status === 'error' ? loaded(FEW) : current))
        }
      />
    </div>
  )
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))

async function openPicker(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLElement>('[aria-label="Edit labels"]')?.click()
  await settle()
}

async function pick(frame: HTMLElement): Promise<void> {
  await openPicker(frame)
  document.querySelector<HTMLElement>('[cmdk-item][data-value="enhancement"]')?.click()
  await settle()
}

async function pickThenClose(frame: HTMLElement): Promise<void> {
  await pick(frame)
  frame.querySelector<HTMLElement>('[aria-label="Edit labels"]')?.click()
  await settle()
}

const rowAt = (width: number, state: State = {}): ComponentFixture =>
  defineFixture({ width: width + FRAME_PADDING, render: () => <Panel {...state} /> })

// Against the window's right edge with room above, where the real sidebar limits the list.
const pickerAt = (
  width: number,
  state: State = {},
  interact: ComponentFixture['interact'] = openPicker
): ComponentFixture =>
  defineFixture({
    width: 1280,
    setup: () => stubProvider(state),
    render: () => (
      <div className="-mr-4 ml-auto flex h-96 flex-col justify-end bg-sidebar" style={{ width }}>
        <Panel {...state} />
      </div>
    ),
    interact
  })

const MANY = { labels: loaded([...FEW, ...OTHERS]) }
const EMPTY = { labels: loaded([]) }
const READ_ONLY_EMPTY = { ...EMPTY, canEdit: false }
const LOADING = { labels: { status: 'loading' } } as const
const FAILED = { labels: { status: 'error', message: 'GitHub rate limit reached.' } } as const

export const few220 = rowAt(220)
export const few260 = rowAt(260)
export const few350 = rowAt(350)
export const few420 = rowAt(420)
export const few800 = rowAt(800)
export const many220 = rowAt(220, MANY)
export const many260 = rowAt(260, MANY)
export const many350 = rowAt(350, MANY)
export const many420 = rowAt(420, MANY)
export const many800 = rowAt(800, MANY)
export const readOnly350 = rowAt(350, { canEdit: false })
export const empty220 = rowAt(220, EMPTY)
export const empty260 = rowAt(260, EMPTY)
export const empty350 = rowAt(350, EMPTY)
export const empty420 = rowAt(420, EMPTY)
export const empty800 = rowAt(800, EMPTY)
export const readOnlyEmpty220 = rowAt(220, READ_ONLY_EMPTY)
export const readOnlyEmpty260 = rowAt(260, READ_ONLY_EMPTY)
export const readOnlyEmpty350 = rowAt(350, READ_ONLY_EMPTY)
export const readOnlyEmpty420 = rowAt(420, READ_ONLY_EMPTY)
export const readOnlyEmpty800 = rowAt(800, READ_ONLY_EMPTY)
export const loading220 = rowAt(220, LOADING)
export const loading260 = rowAt(260, LOADING)
export const loading350 = rowAt(350, LOADING)
export const loading420 = rowAt(420, LOADING)
export const loading800 = rowAt(800, LOADING)
export const failed220 = rowAt(220, FAILED)
export const failed260 = rowAt(260, FAILED)
export const failed350 = rowAt(350, FAILED)
export const failed420 = rowAt(420, FAILED)
export const failed800 = rowAt(800, FAILED)
export const picker220 = pickerAt(220)
export const picker260 = pickerAt(260)
export const picker350 = pickerAt(350)
export const picker420 = pickerAt(420)
export const picker800 = pickerAt(800)
export const pickerLoading = pickerAt(260, { choices: 'pending' })
export const pickerFailed = pickerAt(260, { choices: 'fails' })
export const pickerEmpty = pickerAt(260, { ...EMPTY, choices: 'none' })
export const picked = pickerAt(350, {}, pick)
export const saving = pickerAt(350, { save: 'pending' }, pickThenClose)
export const saveFailed = pickerAt(260, { save: 'fails' }, pickThenClose)
export const saveFailedOpen = pickerAt(260, { save: 'fails' }, pick)
