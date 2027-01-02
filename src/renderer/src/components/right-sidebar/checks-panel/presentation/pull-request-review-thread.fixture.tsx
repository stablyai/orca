import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { PRComment } from '#shared/github/comments/comment-types'
import {
  getPRCommentGroupId,
  groupPRComments,
  type PRCommentGroup
} from '#shared/source-control/review-comments/pr-comment-groups'
import { PullRequestReviewThread } from './pull-request-review-thread'

const NOW = Date.parse('2027-01-02T12:00:00Z')
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#8b5cf6"/></svg>')}`
let ids = 0
const comment = (
  author: string,
  hoursAgo: number,
  body: string,
  rest: Partial<PRComment> = {}
): PRComment => ({
  id: ++ids,
  author,
  authorAvatarUrl: PICTURE,
  body,
  createdAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
  url: 'https://example.com/pull/12345#comment',
  reactionSubjectId: `subject-${ids}`,
  ...rest
})
const thread = (threadId: string, file: string, line: number, isResolved = false) => {
  return { threadId, path: `src/renderer/src/components/right-sidebar/${file}`, line, isResolved }
}
const OPEN = thread('open', 'checks-panel/presentation/pull-request-activity-section.tsx', 240)
const BOT = thread('bot', 'hosted-review/actions/use-pull-request-header-actions.tsx', 188)
const DONE = thread('done', 'checks-panel/presentation/pull-request-header.tsx', 151, true)

const BOT_NOTE = `⚠️ **Potential issue** | 🟠 **Major**

**The ready split stays full width in a wide pane.**

\`ButtonGroup\` keeps \`flex-1\` at every width, so in an 800px sidebar Ready for review stretches across the whole header.
<details><summary>Suggested fix</summary>Use w-fit above 480px.</details>
<details><summary>Prompt for AI agents</summary>Size the ready split to its content.</details>`
const LONG_NOTE = `## Walkthrough
This change moves the review sidebar onto a shared property grid and replaces the triage strip with inline header actions. The header now owns merge, ready-for-review and AI actions through one action scope.
### ELI5
${'Each button now lives next to the thing it changes, so you can merge and fix checks without scrolling. '.repeat(11)}`
const CODE_NOTE = `The width is read before the pane is laid out, so the first frame uses the old one and the row jumps. Reading it from the observer keeps both in step:

\`\`\`ts
const width = useObservedWidth(paneRef) ?? initialPaneWidthFromTheLastVisitOfThisWorkspace
\`\`\`

https://example.com/a/very/long/link/without/any/break/that/has/to/wrap/inside/the/card`
const SCREENSHOT = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240"><rect width="640" height="240" fill="#334155"/><rect x="24" y="24" width="260" height="28" rx="6" fill="#94a3b8"/><rect x="24" y="76" width="592" height="140" rx="6" fill="#64748b"/></svg>')}`
const REACTIONS = (['+1', 'eyes'] as const).map((content, i) => ({ content, count: 3 - 2 * i }))
const QUESTION =
  'Could this read the cached value first? The panel flickers on every switch between workspaces, and at the narrow sidebar width the whole header jumps by a line.'

const [open, botThread, done, outdated, gitLab, plain, longNote, code, screenshot] =
  groupPRComments([
    comment('another-very-long-teammate-name', 2, QUESTION, { ...OPEN, reactions: REACTIONS }),
    comment('style-review-bot', 22, BOT_NOTE, BOT),
    comment('MorganDelacroix', 20, 'Good catch. Sizing it to the label in the next push.', BOT),
    comment('style-review-bot', 23, 'Nit: `formatHeaderAge` is computed on every render.', DONE),
    comment('long-handle-contributor-28ch', 22, 'Thanks, fixed in the next push.', DONE),
    comment('long-handle-contributor-28ch', 50, 'Is this still needed?', {
      ...thread('outdated', 'checks-panel/presentation/pull-request-header.tsx', 64),
      isOutdated: true
    }),
    comment('long-handle-contributor-28ch', 3, 'Please add the missing case.', {
      ...thread('gitlab', 'checks-panel/presentation/checks-pane.tsx', 31),
      reactionSubjectId: undefined
    }),
    comment('MorganDelacroix', 5, 'Ready for another look.'),
    comment('release-automation-reviewer-bot', 26, LONG_NOTE),
    comment('long-handle-contributor-28ch', 4, CODE_NOTE),
    comment('MorganDelacroix', 1, 'Before the change:\n\n![before](before.png)', {
      bodyImageUrls: { 'before.png': SCREENSHOT }
    })
  ])

// Unsent text stays with its review, so each fixture shows its own.
let reviews = 0

function Cards({
  show,
  answer,
  disabledReason,
  gitLab
}: {
  show: PRCommentGroup[]
  answer?: 'refused' | 'never'
  disabledReason?: string
  gitLab?: boolean
}): React.JSX.Element {
  const [reviewKey] = useState(() => `thread-fixture-${++reviews}`)
  const [queued, setQueued] = useState<unknown>()
  const [resolved, setResolved] = useState<Record<string, boolean>>({ done: true })
  const settle = <T,>(value: T): Promise<T> =>
    answer === 'never' ? new Promise(() => {}) : Promise.resolve(value)
  const refused = answer === 'refused'
  return (
    <div className="flex flex-col gap-3 bg-sidebar p-3">
      {show.map((shown) => {
        const group = { ...shown }
        if (group.kind === 'thread') {
          group.root = { ...group.root, isResolved: resolved[group.threadId] ?? false }
        }
        const gitHub = {
          onReply: () => settle({ ok: !refused, error: 'GitHub rate limit reached.' } as const),
          onEditComment: () => settle(!refused),
          onDeleteComment: () => {},
          onSetReaction: () => settle(true)
        }
        return (
          <PullRequestReviewThread
            key={getPRCommentGroupId(group)}
            group={group}
            reviewKey={reviewKey}
            now={NOW}
            botAuthorOverrides={new Set()}
            viewer={{ login: 'MorganDelacroix', avatarUrl: PICTURE }}
            queue={{ queued: queued === shown, onToggle: () => setQueued(shown) }}
            replyDisabledReason={disabledReason}
            onOpenLocation={() => {}}
            onResolve={(threadId, resolve) => {
              setResolved((all) => ({ ...all, [threadId]: resolve !== refused }))
              return settle(!refused)
            }}
            {...(gitLab ? {} : gitHub)}
          />
        )
      })}
    </div>
  )
}

const at = (state: React.ComponentProps<typeof Cards>, interact?: ComponentFixture['interact']) =>
  defineFixture({
    width: 1220,
    interact,
    render: () =>
      [220, 350, 500].map((width) => (
        <div key={width} className="mr-6 inline-block align-top" style={{ width }}>
          <Cards {...state} />
        </div>
      ))
  })

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250))
const press = (frame: HTMLElement, selector: string): Promise<void> => {
  frame.querySelectorAll<HTMLElement>(selector).forEach((button) => button.click())
  return settled()
}
async function type(frame: HTMLElement, text: string): Promise<void> {
  for (const box of frame.querySelectorAll('textarea')) {
    box.focus()
    box.select()
    document.execCommand('insertText', false, text)
  }
  await settled()
}
const reply = (frame: HTMLElement): Promise<void> =>
  type(frame, 'Yes, reading the cached value first in the next push.')
const replyAndSend = async (frame: HTMLElement): Promise<void> => {
  await reply(frame)
  await press(frame, 'button[aria-label="Reply"]')
}
async function edit(frame: HTMLElement): Promise<void> {
  for (const more of frame.querySelectorAll<HTMLElement>('[aria-label="More comment actions"]')) {
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await settled()
    await press(document.body, '[role="menuitem"]:has(.lucide-pencil)')
  }
  await type(frame, 'Ready for another look. The header no longer jumps.')
}
async function save(frame: HTMLElement): Promise<void> {
  await edit(frame)
  await press(frame, 'button[data-size="sidebar-form"]:last-child')
}

export const threads = at({ show: [open, botThread, done, outdated] })
export const comments = at({ show: [plain, longNote, code, screenshot] })
export const resolvedOpen = at({ show: [done] }, (frame) => press(frame, 'article > button'))
export const replying = at({ show: [open] }, reply)
export const replySending = at({ show: [open], answer: 'never' }, replyAndSend)
export const replyRefused = at({ show: [open], answer: 'refused' }, replyAndSend)
export const editing = at({ show: [plain] }, edit)
export const editSaving = at({ show: [plain], answer: 'never' }, save)
export const editRefused = at({ show: [plain], answer: 'refused' }, save)
export const noPermission = at({
  show: [open, plain],
  disabledReason: 'Commenting requires a GitHub PR repository target.'
})
export const gitLabThread = at({ show: [gitLab], gitLab: true })
