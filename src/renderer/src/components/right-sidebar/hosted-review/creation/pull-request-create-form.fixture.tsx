import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { hostedReviewCreateFailureMessage } from '../provider-actions/hosted-review-create-failure-copy'
import { PullRequestCreateForm, type PullRequestCreateFormProps } from './pull-request-create-form'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const BRANCH = 'feature/pull-request-sidebar-property-grid-with-inline-actions'
const PARENT_BASE = 'feature/settings-property-grid'
const BRANCHES = ['main', 'develop', 'release/2.4', 'release/maintenance', PARENT_BASE]
const BODY =
  '## ELI5\nThe pull request sidebar used to show a strip of buttons above everything else. Now each action lives next to the thing it changes: Merge sits in the header, reviewers and labels are rows you edit in place, and comments read as one compact activity list.'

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
        setBaseResults={() => {}}
        baseSearchPending={false}
        baseSearchError={null}
        aiGenerationEnabled
        generating={false}
        generateDisabled={false}
        generateError={null}
        createError={null}
        isCreating={false}
        pushBeforeCreate
        createBlocked={false}
        onGenerate={() => {}}
        onCancelGenerate={() => {}}
        onCreate={() => {}}
        {...props}
      />
    </div>
  )
}

const pushedForm = (): React.JSX.Element => (
  <FormState pushBeforeCreate={false} onRefresh={() => {}} />
)
const stackableForm = (): React.JSX.Element => <FormState base={PARENT_BASE} />
const generatingForm = (): React.JSX.Element => <FormState generating />

function openMenu(frame: HTMLElement): void {
  frame
    .querySelector('[aria-haspopup="menu"]')
    ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

export const pushed220 = defineFixture({ width: 220 + FRAME_PADDING, render: pushedForm })
export const pushed260 = defineFixture({ width: 260 + FRAME_PADDING, render: pushedForm })
export const pushed350 = defineFixture({ width: 350 + FRAME_PADDING, render: pushedForm })
export const pushed420 = defineFixture({ width: 420 + FRAME_PADDING, render: pushedForm })
export const pushed800 = defineFixture({ width: 800 + FRAME_PADDING, render: pushedForm })

export const stackable220 = defineFixture({ width: 220 + FRAME_PADDING, render: stackableForm })
export const stackable260 = defineFixture({ width: 260 + FRAME_PADDING, render: stackableForm })
export const stackable350 = defineFixture({ width: 350 + FRAME_PADDING, render: stackableForm })
export const stackable420 = defineFixture({ width: 420 + FRAME_PADDING, render: stackableForm })
export const stackable800 = defineFixture({ width: 800 + FRAME_PADDING, render: stackableForm })

export const generating220 = defineFixture({ width: 220 + FRAME_PADDING, render: generatingForm })
export const generating260 = defineFixture({ width: 260 + FRAME_PADDING, render: generatingForm })
export const generating350 = defineFixture({ width: 350 + FRAME_PADDING, render: generatingForm })
export const generating420 = defineFixture({ width: 420 + FRAME_PADDING, render: generatingForm })
export const generating800 = defineFixture({ width: 800 + FRAME_PADDING, render: generatingForm })

export const creating = defineFixture({
  width: 350 + FRAME_PADDING,
  render: () => <FormState body={BODY} isCreating generateDisabled />
})

export const pushFailed = defineFixture({
  width: 350 + FRAME_PADDING,
  render: () => <FormState createError="Push failed. Check your connection and try again." />
})

export const createFailed = defineFixture({
  width: 350 + FRAME_PADDING,
  render: () => (
    <FormState
      pushBeforeCreate={false}
      onRefresh={() => {}}
      createError={hostedReviewCreateFailureMessage('base_not_on_remote', 'github', PARENT_BASE)}
    />
  )
})

export const sameBase = defineFixture({
  width: 350 + FRAME_PADDING,
  render: () => <FormState base={BRANCH} />
})

export const gitlabMenu = defineFixture({
  width: 350 + FRAME_PADDING,
  render: () => <FormState provider="gitlab" />,
  interact: openMenu
})

export const noDrafts = defineFixture({
  width: 350 + FRAME_PADDING,
  render: () => <FormState provider="bitbucket" />
})

export const createMenu = defineFixture({
  width: 350 + FRAME_PADDING,
  render: pushedForm,
  interact: openMenu
})

export const basePicker = defineFixture({
  width: 350 + FRAME_PADDING,
  render: pushedForm,
  interact: (frame) => frame.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.click()
})
