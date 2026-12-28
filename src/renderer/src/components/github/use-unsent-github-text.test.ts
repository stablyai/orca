// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { GitHubWorkItemTargetContext } from '@/lib/work-items/github/github-work-item-target-context'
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

it('never lets a kept description draft replace a newer description', async () => {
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
