import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { buildUpdatePRBodyParams } from './pr-title-edit'
import { useMobilePrTextAction } from './use-mobile-pr-text-action'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

it('preserves edits that only add or remove Markdown code block indentation', () => {
  expect(buildUpdatePRBodyParams(1, '    npm test', 'npm test')).toEqual({
    prNumber: 1,
    body: '    npm test'
  })
  expect(buildUpdatePRBodyParams(1, 'npm test', '    npm test')).toEqual({
    prNumber: 1,
    body: 'npm test'
  })
})

// Race: a branch switch changes the PR under the mounted hook while a save is still out.
it("keeps one PR's unanswered save from locking the next PR's editor", async () => {
  const fake = createFakeRpcClient()
  let actions!: ReturnType<typeof useMobilePrTextAction>
  const Screen = ({ prNumber }: { prNumber: number }) => {
    actions = useMobilePrTextAction({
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
    first = actions.save('title', 'New title 1', 'Old title 1', 'Old title 1')
  })
  expect(actions.saving).toBe(true)
  act(() => screen.update(tree(2)))
  expect(actions.saving).toBe(false)

  let second!: Promise<boolean>
  await act(async () => {
    second = actions.save('title', 'New title 2', 'Old title 2', 'Old title 2')
  })
  expect(fake.requests).toHaveLength(2)
  expect(actions.saving).toBe(true)

  act(() => screen.update(tree(1)))
  expect(actions.saving).toBe(true)
  await act(async () => {
    fake.requests[0]!.reject(new Error('PR 1 refused'))
    await first
  })
  expect(actions.saving).toBe(false)
  expect(actions.error).toBe('PR 1 refused')

  act(() => screen.update(tree(2)))
  expect(actions.saving).toBe(true)
  await act(async () => {
    fake.requests[1]!.reject(new Error('PR 2 refused'))
    await second
  })
  expect(actions.saving).toBe(false)
  expect(actions.error).toBe('PR 2 refused')
  act(() => screen.unmount())
})
