import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { PRComment } from '#shared/github/comments/comment-types'
import { groupPRComments } from '#shared/source-control/review-comments/pr-comment-groups'
import { PullRequestReviewThread } from './pull-request-review-thread'

const NOW = Date.parse('2026-12-28T12:00:00Z')
const picture = (login: string, color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="${color}"/><text x="10" y="13.5" font-size="10" font-weight="600" font-family="sans-serif" text-anchor="middle" fill="#fff">${login[0]}</text></svg>`)}`
const COLORS: Record<string, string> = {
  'another-very-long-teammate-name': '#10b981',
  'style-review-bot': '#ea580c',
  MorganDelacroix: '#8b5cf6',
  'release-automation-reviewer-bot': '#f97316',
  'long-handle-contributor-28ch': '#0ea5e9'
}
let ids = 0
const comment = (
  author: string,
  hoursAgo: number,
  body: string,
  rest: Partial<PRComment> = {}
): PRComment => ({
  id: ++ids,
  author,
  authorAvatarUrl: picture(author, COLORS[author]),
  body,
  createdAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
  url: 'https://example.com/pull/12345#comment',
  reactionSubjectId: `subject-${ids}`,
  ...rest
})
const thread = (threadId: string, file: string, line: number, isResolved = false) => ({
  threadId,
  path: `src/renderer/src/components/right-sidebar/${file}`,
  line,
  isResolved
})
const OPEN = thread('open', 'checks-panel/presentation/pull-request-activity-section.tsx', 240)
const BOT = thread('bot', 'hosted-review/actions/use-pull-request-header-actions.tsx', 188)
const DONE = thread('done', 'checks-panel/presentation/pull-request-header.tsx', 151, true)

const BOT_NOTE = `⚠️ **Potential issue** | 🟠 **Major**

**The ready split stays full width in a wide pane.**

\`ButtonGroup\` keeps \`flex-1\` at every width, so in an 800px sidebar Ready for review stretches across the whole header.
<details><summary>Suggested fix</summary>

Use \`w-fit\` above 480px.
</details>
<details><summary>Prompt for AI agents</summary>Size the ready split to its content.</details>`
const LONG_NOTE = `## Walkthrough
This change moves the review sidebar onto a shared property grid and replaces the triage strip with inline header actions. The header now owns merge, ready-for-review and AI actions through one action scope.
## Changes
| Cohort / File(s) | Summary |
| --- | --- |
| \`presentation/pull-request-header.tsx\` | New header with byline, state icon and inline actions. |
### ELI5
${'Each button now lives next to the thing it changes, so you can merge and fix checks without scrolling. '.repeat(9)}`
const GROUPS = groupPRComments([
  comment(
    'another-very-long-teammate-name',
    2,
    'Could this read the cached value first? The panel flickers on every switch between workspaces, and at the narrow sidebar width the whole header jumps by a line.',
    {
      ...OPEN,
      reactions: [
        { content: '+1', count: 3 },
        { content: 'eyes', count: 1 }
      ]
    }
  ),
  comment('style-review-bot', 22, BOT_NOTE, BOT),
  comment('MorganDelacroix', 20, 'Good catch. Sizing it to the label in the next push.', BOT),
  comment('release-automation-reviewer-bot', 26, LONG_NOTE),
  comment('MorganDelacroix', 5, 'Ready for another look.'),
  comment('style-review-bot', 23, 'Nit: `formatHeaderAge` is computed on every render.', DONE),
  comment('long-handle-contributor-28ch', 22, 'Thanks, fixed in the next push.', DONE)
])

type State = { show: number[]; disabledReason?: string; fails?: boolean }

// Unsent text stays with its review, so each fixture shows its own.
let reviews = 0

function Cards({ show, disabledReason, fails = false }: State): React.JSX.Element {
  const [reviewKey] = useState(() => `thread-fixture-${++reviews}`)
  const [queued, setQueued] = useState(false)
  const [resolved, setResolved] = useState<Record<string, boolean>>({ done: true })
  return (
    <div className="flex flex-col gap-3 bg-sidebar p-3">
      {show.map((index) => {
        const group = GROUPS[index]
        return (
          <PullRequestReviewThread
            key={index}
            group={
              group.kind === 'thread'
                ? {
                    ...group,
                    root: { ...group.root, isResolved: resolved[group.threadId] ?? false }
                  }
                : group
            }
            reviewKey={reviewKey}
            now={NOW}
            botAuthorOverrides={new Set()}
            viewer={{ login: 'MorganDelacroix', avatarUrl: picture('M', '#8b5cf6') }}
            queue={{ queued: queued && index === show[0], onToggle: () => setQueued(!queued) }}
            replyDisabledReason={disabledReason}
            onOpenLocation={() => {}}
            onReply={async () =>
              fails ? { ok: false, error: 'GitHub rate limit reached.' } : { ok: true }
            }
            onEditComment={async () => !fails}
            onDeleteComment={() => {}}
            onSetReaction={async () => true}
            onResolve={async (threadId, resolve) => {
              setResolved((all) => ({ ...all, [threadId]: fails ? !resolve : resolve }))
              return !fails
            }}
          />
        )
      })}
    </div>
  )
}

// The fixture browser is 1280px wide, so each state takes two shots.
const at = (widths: number[], state: State, interact?: ComponentFixture['interact']) =>
  defineFixture({
    width: 1276,
    render: () => (
      <div className="flex items-start gap-6">
        {widths.map((width) => (
          <div key={width} className="shrink-0" style={{ width }}>
            <Cards {...state} />
          </div>
        ))}
      </div>
    ),
    interact
  })
const NARROW = [220, 260, 350]
const WIDE = [420, 800]

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))
async function press(frame: HTMLElement, selector: string): Promise<void> {
  frame.querySelectorAll<HTMLElement>(selector).forEach((button) => button.click())
  await settle()
}
const openResolved = (frame: HTMLElement): Promise<void> => press(frame, 'article > button')
async function sendAndFail(frame: HTMLElement): Promise<void> {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  for (const box of frame.querySelectorAll('textarea')) {
    setValue?.call(box, 'Yes, reading the cached value first in the next push.')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await settle()
  await press(
    frame,
    'button[aria-label="Reply"], [data-variant="outline-clear"][data-size="sidebar-form"]'
  )
}

const THREAD = { show: [0] }
const BOT_THREAD = { show: [1] }
const COMMENTS = { show: [2, 3, 4] }
const RESOLVED = { show: [4] }
const FAILS = { show: [0], fails: true }
const OFF = { show: [0], disabledReason: 'Commenting requires a GitHub PR repository target.' }

export const threadNarrow = at(NARROW, THREAD)
export const threadWide = at(WIDE, THREAD)
export const botThreadNarrow = at(NARROW, BOT_THREAD)
export const botThreadWide = at(WIDE, BOT_THREAD)
export const commentsNarrow = at(NARROW, COMMENTS)
export const commentsWide = at(WIDE, COMMENTS)
export const resolvedOpenNarrow = at(NARROW, RESOLVED, openResolved)
export const resolvedOpenWide = at(WIDE, RESOLVED, openResolved)
export const replyFailedNarrow = at(NARROW, FAILS, sendAndFail)
export const replyFailedWide = at(WIDE, FAILS, sendAndFail)
export const replyDisabledNarrow = at(NARROW, OFF)
export const replyDisabledWide = at(WIDE, OFF)
