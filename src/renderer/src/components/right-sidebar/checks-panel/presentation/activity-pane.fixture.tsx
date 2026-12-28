import { useState } from 'react'
import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { PRComment } from '#shared/github/comments/comment-types'
import { ActivityPane } from './activity-pane'

const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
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
  hours: number,
  body: string,
  rest: Partial<PRComment> = {}
): PRComment => ({
  id: ++ids,
  author,
  authorAvatarUrl: picture(author, COLORS[author]),
  body,
  createdAt: ago(hours),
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
const BOT = thread('bot', 'provider-actions/use-pull-request-header-actions.tsx', 188)
const DONE = thread('done', 'presentation/pull-request-sidebar-header.tsx', 151, true)
const COMMENTS = [
  comment(
    'another-very-long-teammate-name',
    2,
    'Could this read the cached value first? The panel flickers on every switch between workspaces, and at the narrow sidebar width the whole header jumps by a line.',
    {
      ...thread('open', 'presentation/pull-request-activity-section.tsx', 240),
      reactions: [
        { content: '+1', count: 3 },
        { content: 'eyes', count: 1 }
      ]
    }
  ),
  comment(
    'style-review-bot',
    22,
    '**The ready split stays full width in a wide pane.**\n\n`ButtonGroup` keeps `flex-1` at every width, so in an 800px sidebar Ready for review stretches across the whole header.',
    BOT
  ),
  comment('MorganDelacroix', 20, 'Good catch. Sizing it to the label in the next push.', BOT),
  comment(
    'release-automation-reviewer-bot',
    26,
    '## Walkthrough\nThis change moves the review sidebar onto a shared property grid and replaces the triage strip with inline header actions.'
  ),
  comment('style-review-bot', 23, 'Nit: `formatHeaderAge` is computed on every render.', DONE),
  comment('long-handle-contributor-28ch', 22, 'Thanks, fixed in the next push.', DONE)
]
const check = (name: string) =>
  ({ name, status: 'completed', conclusion: 'failure', url: null, completedAt: ago(3) }) as const

type State = {
  comments?: PRComment[]
  read?: 'loading' | 'error'
  bare?: boolean
  off?: boolean
}

// Unsent text and queues stay with their review, so each pane shows its own.
let reviews = 0

function Pane({ comments = COMMENTS, read, bare = false, off }: State): React.JSX.Element {
  const [key] = useState(() => `activity-fixture-${++reviews}`)
  const [resolved, setResolved] = useState<Record<string, boolean>>({ done: true })
  const shown = read || bare ? [] : comments
  return (
    <div className="bg-sidebar">
      <ActivityPane
        comments={shown.map((c) =>
          c.threadId ? { ...c, isResolved: resolved[c.threadId] ?? false } : c
        )}
        commentsLoading={read === 'loading'}
        loadingSkeleton={read === 'loading'}
        commentsError={read === 'error' ? 'GitHub rate limit reached.' : null}
        commentsDisabled={off}
        commentsDisabledReason="Commenting requires a GitHub PR repository target."
        resolveCommentsWithAIDisabled={off}
        resolveCommentsWithAIDisabledReason="Reconnect devbox to send comments."
        selectionContextKey={key}
        viewer={{ login: 'MorganDelacroix', avatarUrl: picture('M', '#8b5cf6') }}
        events={{
          review: { provider: 'github', state: 'open', baseRefName: 'main' },
          checks: bare ? [] : [check('build-and-test'), check('lint')],
          pipelineCheck: null,
          reviewers: bare
            ? []
            : [
                {
                  kind: 'user',
                  login: 'long-handle-contributor-28ch',
                  avatarUrl: '',
                  requested: false,
                  state: 'APPROVED'
                }
              ],
          author: bare ? null : 'MorganDelacroix',
          openedAt: ago(48)
        }}
        onRetry={() => {}}
        onAddComment={async () => ({ ok: false, error: 'GitHub rate limit reached.' })}
        onResolveSelectedCommentsWithAI={() => {}}
        onReply={async () => ({ ok: true })}
        onResolve={async (id, resolve) => {
          setResolved((all) => ({ ...all, [id]: resolve }))
          return true
        }}
        onEditComment={async () => true}
        onDeleteComment={() => {}}
        onSetReaction={async () => true}
        onOpenLocation={() => {}}
      />
    </div>
  )
}

// The fixture browser is 1280px wide, so each state takes two shots.
const at = (widths: number[], state: State = {}, interact?: ComponentFixture['interact']) =>
  defineFixture({
    width: widths.length > 1 ? 1276 : widths[0],
    render: () => (
      <div className="flex items-start gap-6">
        {widths.map((width) => (
          <div key={width} className="shrink-0" style={{ width }}>
            <Pane {...state} />
          </div>
        ))}
      </div>
    ),
    interact
  })
const NARROW = [220, 260, 350]
const WIDE = [420, 800]

async function press(frame: HTMLElement, find: (button: HTMLElement) => boolean): Promise<void> {
  ;[...frame.querySelectorAll<HTMLElement>('button')].filter(find).forEach((b) => b.click())
  await new Promise((resolve) => setTimeout(resolve, 300))
}
const named = (name: string) => (button: HTMLElement) =>
  button.ariaLabel === name || button.textContent === name
const humans = (frame: HTMLElement) => press(frame, named('Humans'))
const bots = (frame: HTMLElement) => press(frame, named('Bots'))
const queue = (frame: HTMLElement) => press(frame, named('Queue for agent'))
async function openMenu(): Promise<void> {
  const trigger = document.querySelector('[aria-label="Comment display options"]')
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 300))
}
async function timeline(frame: HTMLElement): Promise<void> {
  for (const trigger of frame.querySelectorAll('[aria-label="Comment display options"]')) {
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 200))
    document.querySelector<HTMLElement>('[role=menuitemradio]:last-child')?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}
const compose = (frame: HTMLElement) => press(frame, named('Add comment'))
async function composeAndFail(frame: HTMLElement): Promise<void> {
  await compose(frame)
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  for (const box of frame.querySelectorAll('textarea[placeholder="Add a PR comment"]')) {
    setValue?.call(box, 'Ready for another look.')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await press(frame, named('Send'))
}

const HUMAN_ONLY = { comments: COMMENTS.slice(0, 1) }
const SHORT = { comments: COMMENTS.slice(4) }
const EMPTY = { bare: true }
const LOADING = { read: 'loading' } as const
const FAILED = { read: 'error' } as const

export const allNarrow = at(NARROW)
export const allWide = at(WIDE)
export const humansNarrow = at(NARROW, {}, humans)
export const humansWide = at(WIDE, {}, humans)
export const botsNarrow = at(NARROW, {}, bots)
export const botsWide = at(WIDE, {}, bots)
export const noBotsNarrow = at(NARROW, HUMAN_ONLY, bots)
export const noBotsWide = at(WIDE, HUMAN_ONLY, bots)
export const timelineNarrow = at(NARROW, {}, timeline)
export const timelineWide = at(WIDE, {}, timeline)
export const menu220 = at([220], {}, openMenu)
export const menu260 = at([260], {}, openMenu)
export const menu350 = at([350], {}, openMenu)
export const menu420 = at([420], {}, openMenu)
export const menu800 = at([800], {}, openMenu)
export const composerNarrow = at(NARROW, SHORT, compose)
export const composerWide = at(WIDE, SHORT, compose)
export const composerFailedNarrow = at(NARROW, SHORT, composeAndFail)
export const composerFailedWide = at(WIDE, SHORT, composeAndFail)
export const queuedNarrow = at(NARROW, {}, queue)
export const queuedWide = at(WIDE, {}, queue)
export const emptyNarrow = at(NARROW, EMPTY)
export const emptyWide = at(WIDE, EMPTY)
export const loadingNarrow = at(NARROW, LOADING)
export const loadingWide = at(WIDE, LOADING)
export const failedNarrow = at(NARROW, FAILED)
export const failedWide = at(WIDE, FAILED)
export const disabledNarrow = at(NARROW, { off: true })
export const disabledWide = at(WIDE, { off: true })
