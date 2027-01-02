import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type {
  SidebarDescriptionData,
  SidebarDetailState
} from '../review-data/pull-request-sidebar-detail-state'
import { PullRequestDescriptionSection } from './pull-request-description-section'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const BODY = `# Summary
## ELI5
The pull request sidebar used to show a strip of buttons above everything else. Now each action lives next to the thing it changes: Merge sits in the header, reviewers and labels are rows you edit in place, and comments read as one compact activity list.
## What changed
### Header
- \`pull-request-sidebar-header.tsx\` owns the byline, state and inline actions through one action scope.
#### Removed
- The triage strip and its conflict summary are removed.
### Properties
- \`pull-request-properties.tsx\` renders branch, checks, reviewers and labels on a shared property grid.
## Testing
- Opened 12 pull requests across 4 repositories and switched between them at 260, 420 and 800px.
- Merged, marked ready and re-ran checks from the header on a draft and a failing pull request.`
// GitHub's rules, not chat's: ~one~ tilde strikes, emoji names draw, and a carousel fence stays code.
const GITHUB_TEXT = `A first paragraph long enough to fill its whole line and wrap under the edit button, fixing #12310 :tada: with ~flaky~ checks and <kbd>Enter</kbd>.

| Provider | Description |
| --- | --- |
| GitHub | Shown and edited here |

> [!NOTE]
> Reviews are paused while this is a draft.

- [x] Linux
- [ ] Windows

\`\`\`carousel
![shot](https://example.com/a.png)
\`\`\`

@everyone see [the notes](https://example.com/notes) or src/renderer/src/components/right-sidebar/checks-panel/presentation/pull-request-description-section.tsx`

const CODE_FIRST = `\`\`\`ts
const pullRequestDescription = await readPullRequestDescription(reviewKey)
\`\`\`

After the code.`
const TABLE_FIRST = `| Provider | Description |
| --- | --- |
| GitHub | Shown and edited here |

After the table.`

const loaded = (body: string): SidebarDetailState<SidebarDescriptionData> => ({
  status: 'loaded',
  data: { body },
  empty: !body.trim()
})

// Long enough for the browser to drop the focus of anything disabled meanwhile.
const REFUSAL_MS = 400

let nextReview = 0

function SectionState({
  description: initial = loaded(BODY),
  canEdit = true,
  save = 'ok'
}: {
  description?: SidebarDetailState<SidebarDescriptionData>
  canEdit?: boolean
  save?: 'ok' | 'fails' | 'pending'
}): React.JSX.Element {
  const [description, setDescription] = useState(initial)
  const [reviewKey] = useState(() => `fixture-${nextReview++}`)
  return (
    <div className="bg-sidebar px-3">
      <PullRequestDescriptionSection
        reviewKey={reviewKey}
        description={description}
        githubRepo={{ owner: 'stablyai', repo: 'orca' }}
        canEdit={canEdit}
        onRetry={() => setDescription(loaded(BODY))}
        onSave={async (body) => {
          if (save === 'pending') {
            await new Promise(() => {})
          }
          if (save === 'fails') {
            await new Promise((resolve) => setTimeout(resolve, REFUSAL_MS))
            throw new Error('You need write access to edit this pull request.')
          }
          setDescription(loaded(body))
        }}
      />
    </div>
  )
}

const nextPaint = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))
const button = (frame: HTMLElement, name: string): HTMLElement | undefined =>
  [...frame.querySelectorAll('button')].find(
    (node) => node.textContent === name || node.ariaLabel === name
  )

async function edit(frame: HTMLElement): Promise<void> {
  button(frame, 'Edit description')?.click()
  await nextPaint()
}

async function changeAndSave(frame: HTMLElement): Promise<void> {
  await edit(frame)
  const field = frame.querySelector('textarea')
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
    field,
    `${BODY}\n- One more line.`
  )
  field?.dispatchEvent(new Event('input', { bubbles: true }))
  await nextPaint()
  button(frame, 'Save')?.click()
  await nextPaint()
}

async function changeAndGetRefused(frame: HTMLElement): Promise<void> {
  await changeAndSave(frame)
  await new Promise((resolve) => setTimeout(resolve, REFUSAL_MS))
}

const sectionAt = (
  width: number,
  props: React.ComponentProps<typeof SectionState> = {},
  interact?: ComponentFixture['interact']
): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    render: () => <SectionState {...props} />,
    interact
  })

const EMPTY = { description: loaded('') }
const LOADING = { description: { status: 'loading' } } as const
const FAILED = { description: { status: 'error', message: 'GitHub rate limit reached.' } } as const

const LONG_TEXT = {
  description: loaded(
    `src/renderer/src/components/right-sidebar/checks-panel/presentation/pull-request-description-section.tsx\n\nhttps://example.com/reports/2027/01/pull-request-sidebar/${'a'.repeat(90)}`
  )
}

export const loaded220 = sectionAt(220)
export const loaded350 = sectionAt(350)
export const loaded500 = sectionAt(500)
export const longText220 = sectionAt(220, LONG_TEXT)
export const longText350 = sectionAt(350, LONG_TEXT)
export const longText500 = sectionAt(500, LONG_TEXT)
export const empty220 = sectionAt(220, EMPTY)
export const empty350 = sectionAt(350, EMPTY)
export const empty500 = sectionAt(500, EMPTY)
export const loading220 = sectionAt(220, LOADING)
export const loading350 = sectionAt(350, LOADING)
export const loading500 = sectionAt(500, LOADING)
export const failed220 = sectionAt(220, FAILED)
export const failed350 = sectionAt(350, FAILED)
export const failed500 = sectionAt(500, FAILED)
export const editing220 = sectionAt(220, {}, edit)
export const editing350 = sectionAt(350, {}, edit)
export const editing500 = sectionAt(500, {}, edit)
export const saving220 = sectionAt(220, { save: 'pending' }, changeAndSave)
export const saving350 = sectionAt(350, { save: 'pending' }, changeAndSave)
export const saving500 = sectionAt(500, { save: 'pending' }, changeAndSave)
export const saveFailed220 = sectionAt(220, { save: 'fails' }, changeAndGetRefused)
export const saveFailed350 = sectionAt(350, { save: 'fails' }, changeAndGetRefused)
export const saveFailed500 = sectionAt(500, { save: 'fails' }, changeAndGetRefused)

export const readOnly = sectionAt(350, { canEdit: false })
export const githubText = sectionAt(350, { description: loaded(GITHUB_TEXT) })
export const codeFirst220 = sectionAt(220, { description: loaded(CODE_FIRST) })
export const codeFirst350 = sectionAt(350, { description: loaded(CODE_FIRST) })
export const tableFirst220 = sectionAt(220, { description: loaded(TABLE_FIRST) })
export const tableFirst350 = sectionAt(350, { description: loaded(TABLE_FIRST) })
