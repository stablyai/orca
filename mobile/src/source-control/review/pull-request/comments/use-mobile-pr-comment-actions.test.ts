import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobilePrCommentActions } from './use-mobile-pr-comment-actions'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

// Race: a branch switch changes the PR under the mounted hook while a write is still out.
it("keeps one PR's unanswered comment and its failure off the next PR", async () => {
  const fake = createFakeRpcClient()
  let actions!: ReturnType<typeof useMobilePrCommentActions>
  const Screen = ({ prNumber }: { prNumber: number }) => {
    actions = useMobilePrCommentActions({
      hostId: 'host-a',
      client: fake,
      connState: 'connected',
      worktreeId: 'wt-a',
      prNumber,
      prRepo: { owner: 'acme', repo: 'widgets' },
      queries: null
    })
    return null
  }
  const queries = new QueryClient()
  const tree = (prNumber: number) =>
    createElement(QueryClientProvider, { client: queries }, createElement(Screen, { prNumber }))
  let screen!: ReturnType<typeof create>
  act(() => {
    screen = create(tree(1))
  })

  let first!: Promise<boolean>
  await act(async () => {
    first = actions.addRootComment('for PR 1')
  })
  act(() => screen.update(tree(2)))
  expect(actions.isRootBusy).toBe(false)

  let second!: Promise<boolean>
  await act(async () => {
    second = actions.addRootComment('for PR 2')
  })
  await act(async () => {
    fake.requests[1]!.reject(new Error('PR 2 refused'))
    await second
  })
  await act(async () => {
    fake.requests[0]!.reject(new Error('PR 1 refused'))
    await first
  })
  expect(actions.error).toBe('PR 2 refused')
  act(() => actions.clearError())
  expect(actions.error).toBeNull()

  act(() => screen.update(tree(1)))
  expect(actions.error).toBe('PR 1 refused')
  act(() => screen.unmount())
})
