import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { hostedReviewCreateFailureMessage } from '../provider-actions/hosted-review-create-failure-copy'
import { PullRequestCreateForm, type PullRequestCreateFormProps } from './pull-request-create-form'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const BRANCH = 'feature/pull-request-sidebar-property-grid-with-inline-actions'
const PARENT_BASE = 'feature/settings-property-grid'
const BRANCHES = ['main', 'develop', 'release/2.4', 'release/maintenance', PARENT_BASE]
const BODY =
  '## ELI5\nThe pull request sidebar used to show a strip of buttons above everything else. Now each action lives next to the thing it changes: Merge sits in the header, reviewers and labels are rows you edit in place, and comments read as one compact activity list.'

const IDLE = { baseSearchPending: false, generating: false, isCreating: false }
const ENABLED = { generateDisabled: false, createBlocked: false }
const NO_ERRORS = { baseSearchError: null, generateError: null, createError: null }
const noop = (): void => {}
const ACTIONS = { setBaseResults: noop, onGenerate: noop, onCancelGenerate: noop, onCreate: noop }

function FormState({
  base: initialBase = 'main',
  body: initialBody = '',
  title: initialTitle = 'Pull request sidebar property grid with inline actions',
  ...props
}: Partial<PullRequestCreateFormProps>): React.JSX.Element {
  const [base, setBase] = useState(initialBase)
  const [title, setTitle] = useState(initialTitle)
  const [body, setBody] = useState(initialBody)
  const [draft, setDraft] = useState(false)
  const [baseQuery, setBaseQuery] = useState('')
  const query = baseQuery.trim().toLowerCase()
  return (
    <div className="bg-sidebar">
      <PullRequestCreateForm
        provider="github"
        branch={BRANCH}
        base={base}
        setBase={setBase}
        repoDefaultBase="main"
        title={title}
        setTitle={setTitle}
        body={body}
        setBody={setBody}
        draft={draft}
        setDraft={setDraft}
        stackedCreationSupported
        stackParentReview={
          base === PARENT_BASE ? { number: 12310, url: 'https://example.com/12310' } : null
        }
        baseQuery={baseQuery}
        setBaseQuery={setBaseQuery}
        baseResults={query.length < 2 ? [] : BRANCHES.filter((name) => name.includes(query))}
        aiGenerationEnabled
        pushBeforeCreate
        {...IDLE}
        {...ENABLED}
        {...NO_ERRORS}
        {...ACTIONS}
        {...props}
      />
    </div>
  )
}

const PUSHED = { pushBeforeCreate: false, onRefresh: () => {} }

const formAt = (
  width: number,
  props: Partial<PullRequestCreateFormProps>,
  interact?: ComponentFixture['interact']
): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    render: () => <FormState {...props} />,
    interact
  })
const at350 = formAt.bind(null, 350)

// Against the window's right edge, where the real sidebar limits the list.
const pickerAt = (width: number): ComponentFixture =>
  defineFixture({
    width: 1280,
    render: () => (
      <div className="-mr-4 ml-auto" style={{ width }}>
        <FormState {...PUSHED} />
      </div>
    ),
    interact: (frame) => frame.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.click()
  })

function openMenu(frame: HTMLElement): void {
  frame
    .querySelector('[aria-haspopup="menu"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

export const pushed220 = formAt(220, PUSHED)
export const pushed260 = formAt(260, PUSHED)
export const pushed350 = formAt(350, PUSHED)
export const pushed420 = formAt(420, PUSHED)
export const pushed800 = formAt(800, PUSHED)
export const stackable220 = formAt(220, { base: PARENT_BASE })
export const stackable260 = formAt(260, { base: PARENT_BASE })
export const stackable350 = formAt(350, { base: PARENT_BASE })
export const stackable420 = formAt(420, { base: PARENT_BASE })
export const stackable800 = formAt(800, { base: PARENT_BASE })
export const generating220 = formAt(220, { generating: true })
export const generating260 = formAt(260, { generating: true })
export const generating350 = formAt(350, { generating: true })
export const generating420 = formAt(420, { generating: true })
export const generating800 = formAt(800, { generating: true })

export const creating = at350({ body: BODY, isCreating: true, generateDisabled: true })
export const pushFailed = at350({
  createError: 'Push failed. Check your connection and try again.'
})
export const createFailed = at350({
  ...PUSHED,
  createError: hostedReviewCreateFailureMessage('base_not_on_remote', 'github', PARENT_BASE)
})
export const sameBase = at350({ base: BRANCH })
export const gitlabMenu = at350({ provider: 'gitlab' }, openMenu)
export const noDrafts = at350({ provider: 'bitbucket' })
export const createMenu = at350(PUSHED, openMenu)

export const basePicker220 = pickerAt(220)
export const basePicker260 = pickerAt(260)
export const basePicker = pickerAt(350)
export const basePicker420 = pickerAt(420)
export const basePicker800 = pickerAt(800)
