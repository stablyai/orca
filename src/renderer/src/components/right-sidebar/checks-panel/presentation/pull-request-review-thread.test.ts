// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { savedReviewTextKey } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { writeNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import type { PRComment } from '#shared/github/comments/comment-types'
import { groupPRComments } from '#shared/source-control/review-comments/pr-comment-groups'
import { PullRequestReviewThread } from './pull-request-review-thread'

const mocks = vi.hoisted(() => ({ toastError: vi.fn(), upload: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/components/github/github-image-upload', () => ({
  captureGitHubImageUpload: () => mocks.upload
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const PLAIN: PRComment = {
  id: 1,
  author: 'sam',
  authorAvatarUrl: '',
  body: 'first',
  createdAt: '2027-01-02T12:00:00Z',
  url: ''
}
const ROOT: PRComment = { ...PLAIN, threadId: 'T1', path: 'a.ts', line: 3, isResolved: false }
const NESTED: PRComment = { ...ROOT, id: 2, body: 'second' }
type CardProps = React.ComponentProps<typeof PullRequestReviewThread>

let root: Root
let host: HTMLElement
let reviews = 0
let reviewKey: string

beforeEach(() => {
  vi.useFakeTimers()
  reviewKey = `card-test-${++reviews}`
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  mocks.toastError.mockReset()
  mocks.upload.mockReset()
})

const show = (comments: PRComment[], props: Partial<CardProps> = {}): void =>
  act(() => {
    const card = createElement(PullRequestReviewThread, {
      group: groupPRComments(comments)[0],
      reviewKey,
      now: 0,
      botAuthorOverrides: new Set<string>(),
      ...props
    })
    root.render(createElement(TooltipProvider, null, card))
  })
const settle = (): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(20)))
const boxes = (): HTMLTextAreaElement[] => [...host.querySelectorAll('textarea')]
const button = (text: string): HTMLButtonElement =>
  [...host.querySelectorAll('button')].find(
    (each) => each.getAttribute('aria-label') === text || each.textContent === text
  )!
const type = (box: HTMLTextAreaElement, text: string): void =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })

it.each([
  ['folded by resolving', () => show([{ ...ROOT, isResolved: true }])],
  ['left', () => act(() => root.render(null))],
  ['on a hidden tab', () => (host.style.display = 'none')]
])('says why a reply was refused when its card was %s meanwhile', async (_, goAway) => {
  const answer = Promise.withResolvers<{ ok: false; error: string }>()
  const onReply = (): Promise<{ ok: false; error: string }> => answer.promise
  show([ROOT], { onReply })
  type(boxes()[0], 'my reply')
  act(() => button('Reply').click())
  goAway()
  answer.resolve({ ok: false, error: 'Rate limit reached.' })
  await settle()
  expect(mocks.toastError.mock.calls).toEqual([[expect.stringContaining('Rate limit')]])
  host.style.display = ''
  show([ROOT], { onReply })
  expect(boxes()[0].value).toBe('my reply')
})

it('shows and sends text saved under a later comment of the thread', async () => {
  const saved = { body: 'nested draft', verdict: 'COMMENT' }
  const onReply = vi.fn(async () => ({ ok: true as const }))
  writeNativeChatDraftCache(savedReviewTextKey(reviewKey, 'reply:2'), JSON.stringify(saved))
  show([ROOT, NESTED], { onReply })
  expect(boxes().map((box) => box.value)).toEqual(['', 'nested draft'])
  act(() => button('Reply').click())
  await settle()
  expect(onReply).toHaveBeenCalledExactlyOnceWith(NESTED, 'nested draft')
  expect(boxes().map((box) => box.value)).toEqual([''])
})

it('can send again after replies were off while a picture uploaded', async () => {
  const uploaded = Promise.withResolvers<string>()
  mocks.upload.mockReturnValue(uploaded.promise)
  const onReply = vi.fn(async () => ({ ok: true as const }))
  const on: Partial<CardProps> = {
    onReply,
    imageUploadAddress: {
      runtime: { kind: 'local' },
      target: { kind: 'slug', owner: 'o', repo: 'r' }
    }
  }
  show([ROOT], on)
  type(boxes()[0], 'see ')
  const paste = new Event('paste', { bubbles: true })
  const files = [new File(['x'], 'a.png', { type: 'image/png' })]
  Object.assign(paste, { clipboardData: { files, types: ['Files'], getData: () => '' } })
  act(() => void boxes()[0].dispatchEvent(paste))
  show([ROOT], { ...on, replyDisabledReason: 'No target.' })
  uploaded.resolve('https://example.com/a.png')
  await settle()
  show([ROOT], on)
  act(() => button('Reply').click())
  await settle()
  expect(onReply).toHaveBeenCalledOnce()
})
