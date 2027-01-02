// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { GitHubWorkItemTargetContext } from '@/lib/work-items/github/github-work-item-target-context'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { writeNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitHubWorkItemTarget } from '../../../../shared/github/work-items/work-item-target'
import { useGitHubDescriptionEdit } from './use-github-description-edit'
import { useUnsentGitHubText } from './use-unsent-github-text'

afterEach(cleanup)

function openReview(number: number, target: RuntimeClientTarget = { kind: 'local' }) {
  const repository = { host: 'github.com', owner: 'acme', repo: 'widgets' }
  const resource: GitHubWorkItemTarget = { repository, type: 'pr', number }
  const item = { resource, target }
  return renderHook(() => useUnsentGitHubText('review'), {
    wrapper: ({ children }) =>
      createElement(GitHubWorkItemTargetContext.Provider, { value: item }, children)
  })
}

it('returns an unsent review to its own pull request only, until it is sent', async () => {
  let page = openReview(7)
  act(() => page.result.current.setVerdict('APPROVE'))
  page.unmount()
  page = openReview(7)
  expect(page.result.current).toMatchObject({ body: '', verdict: 'COMMENT' })

  act(() => page.result.current.setBody('Please split this'))
  act(() => page.result.current.setVerdict('REQUEST_CHANGES'))
  page.unmount()
  const unsent = { body: 'Please split this', verdict: 'REQUEST_CHANGES', sending: false }
  const empty = { body: '', verdict: 'COMMENT', sending: false }
  expect(openReview(8).result.current).toMatchObject(empty)
  const otherHost = openReview(7, { kind: 'environment', environmentId: 'server' })
  expect(otherHost.result.current).toMatchObject(empty)

  page = openReview(7)
  expect(page.result.current).toMatchObject(unsent)
  await act(() => page.result.current.send(async () => false))
  expect(page.result.current).toMatchObject(unsent)

  let accept: (sent: boolean) => void = () => {}
  act(() => {
    void page.result.current.send(() => new Promise((resolve) => (accept = resolve)))
  })
  page.unmount()
  page = openReview(7)
  expect(page.result.current).toMatchObject({ ...unsent, sending: true })
  await act(async () => accept(true))
  expect(page.result.current).toMatchObject(empty)
})

it('keeps an approval without words locked until its answer arrives', async () => {
  let refuse: () => void = () => {}
  const post = () => new Promise<boolean>((resolve) => (refuse = () => resolve(false)))
  let page = openReview(9)
  act(() => page.result.current.setVerdict('APPROVE'))
  act(() => void page.result.current.send(post))
  page.unmount()
  page = openReview(9)
  expect(page.result.current).toMatchObject({ verdict: 'APPROVE', sending: true })

  page.unmount()
  await act(async () => refuse())
  page = openReview(9)
  expect(page.result.current).toMatchObject({ verdict: 'COMMENT', sending: false })
})

it('brings an unsent review back on the next run, and nothing of it once it is sent', async () => {
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  await hydrateNativeChatComposerDrafts()
  let page = openReview(12)
  act(() => page.result.current.setBody('Please split this'))
  act(() => page.result.current.setVerdict('REQUEST_CHANGES'))
  page.unmount()
  window.dispatchEvent(new Event('beforeunload'))
  await nativeChatComposerDraftWritesSettled()
  const key = 'review-comment:local\0acme/widgets\0pr\x0012\0review'
  expect([...(await disk.loadAll()).keys()]).toEqual([key])

  // A new run starts with empty memory and the same disk; the text can load after the page.
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(disk)
  page = openReview(12)
  expect(page.result.current).toMatchObject({ body: '', edited: false })
  await act(() => hydrateNativeChatComposerDrafts())
  expect(page.result.current).toMatchObject({
    body: 'Please split this',
    verdict: 'REQUEST_CHANGES',
    sending: false
  })
  expect(openReview(13).result.current).toMatchObject({ body: '', edited: false })

  await act(() => page.result.current.send(async () => true))
  await nativeChatComposerDraftWritesSettled()
  expect((await disk.loadAll()).size).toBe(0)
  clearNativeChatComposerDraftsForTests()
})

it.each([true, false])(
  'keeps what another window typed during a send that ends with %s',
  async (posted) => {
    let answer: (posted: boolean) => void = () => {}
    let page = openReview(14)
    act(() => page.result.current.setBody('First'))
    act(() => {
      void page.result.current.send(() => new Promise((resolve) => (answer = resolve)))
    })
    page.unmount()
    act(() =>
      writeNativeChatDraftCache(
        'review-comment:local\0acme/widgets\0pr\x0014\0review',
        JSON.stringify({ body: 'First, and more', verdict: 'COMMENT' })
      )
    )
    await act(async () => answer(posted))
    page = openReview(14)
    expect(page.result.current).toMatchObject({ body: 'First, and more', sending: false })
    act(() => page.result.current.discard())
  }
)

it('keeps the box of a running image upload when another window empties it', () => {
  const page = openReview(15)
  act(() => page.result.current.setBody('See'))
  act(() => page.result.current.setUploading(true))
  act(() => writeNativeChatDraftCache('review-comment:local\0acme/widgets\0pr\x0015\0review', ''))
  act(() => page.result.current.discardBlank())
  expect(page.result.current).toMatchObject({ body: '', edited: true, uploading: true })
  act(() => page.result.current.discard())
})

it('does not bring back text typed over an older description to hide a newer one', async () => {
  const open = (body: string) =>
    renderHook((shown: string) => useGitHubDescriptionEdit(shown, 'review-7'), {
      initialProps: body
    })
  let section = open('One\nTwo')
  act(() => section.result.current.start())
  act(() => section.result.current.setDraft('One, edited\nTwo'))
  section.unmount()
  section = open('One\nTwo')
  expect(section.result.current).toMatchObject({ editing: true, draft: 'One, edited\nTwo' })
  section.rerender('One\nTwo\nThree')
  expect(section.result.current).toMatchObject({ editing: true, draft: 'One, edited\nTwo' })

  section.unmount()
  section = open('One\nTwo\nThree')
  expect(section.result.current).toMatchObject({ editing: false, draft: 'One\nTwo\nThree' })

  act(() => section.result.current.start())
  act(() => section.result.current.setDraft('One, edited\nTwo\nThree'))
  section.rerender('One\nTwo\nThree\nFour')
  const posts: unknown[] = []
  const save = () =>
    section.result.current.save(async (...post) => {
      posts.push(post)
      if (posts.length === 1) {
        throw new Error('No answer')
      }
    })
  await act(() => expect(save()).rejects.toThrow('No answer'))
  await act(save)
  expect(posts).toEqual([
    ['One, edited\nTwo\nThree', { baseBody: 'One\nTwo\nThree', unconfirmedBodies: undefined }],
    [
      'One, edited\nTwo\nThree',
      { baseBody: 'One\nTwo\nThree', unconfirmedBodies: ['One, edited\nTwo\nThree'] }
    ]
  ])
})
