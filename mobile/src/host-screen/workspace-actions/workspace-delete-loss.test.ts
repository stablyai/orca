// Data loss: a clean answer from an earlier look, or from before the phone lost the computer, must not
// leave Delete on while the computer is asked again, since an agent may have written files since.
import { focusManager, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { mountFixture } from '../../test-support/mount-fixture'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { useWorkspaceDeleteLoss, type WorkspaceDeleteLoss } from './workspace-delete-loss'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

function openedConfirms() {
  vi.useFakeTimers()
  const fake = createFakeRpcClient()
  const queries = createOrcaQueryClient()
  const row = mountFixture<Worktree>({ worktreeId: 'repo-1::/w/feature', branch: 'feature' })
  const seen: { loss?: WorkspaceDeleteLoss } = {}
  const Question = () => {
    seen.loss = useWorkspaceDeleteLoss({ hostId: 'h', rowClient: fake, routeHost: undefined, row })
    return null
  }
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  const open = async () => {
    const screen = create(
      createElement(QueryClientProvider, { client: queries }, createElement(Question))
    )
    await pass(0)
    return screen
  }
  const answer = async (changed: readonly string[]) => {
    for (const { method, resolve } of fake.requests.splice(0)) {
      resolve(
        rpcSuccess(
          method,
          method === 'git.status'
            ? {
                entries: changed.map((path) => ({ path, status: 'modified', area: 'unstaged' })),
                conflictOperation: 'unknown'
              }
            : { count: 0, samplePaths: [], complete: true }
        )
      )
    }
    await pass(0)
  }

  return { fake, queries, seen, pass, open, answer }
}

it('waits for a new answer when the workspace was clean the last time it was asked about', async () => {
  const { queries, seen, pass, open, answer } = openedConfirms()
  const first = await open()
  await answer([])
  expect(seen.loss).toMatchObject({ kind: 'known', changeCount: 0 })
  act(() => first.unmount())
  await pass(20_000)

  const second = await open()
  expect(seen.loss).toEqual({ kind: 'checking' })
  await pass(2000)
  expect(seen.loss).toEqual({ kind: 'unchecked' })
  await answer(['src/billing.ts'])
  expect(seen.loss).toMatchObject({ kind: 'known', changeCount: 1 })
  act(() => second.unmount())
  queries.clear()
})

it('waits for a new answer when the computer comes back under an open confirm', async () => {
  const { fake, queries, seen, pass, open, answer } = openedConfirms()
  const confirm = await open()
  await answer([])
  expect(seen.loss).toMatchObject({ kind: 'known', changeCount: 0 })

  act(() => fake.pushState('reconnecting'))
  await pass(60_000)
  act(() => fake.pushState('connected'))
  await pass(0)
  expect(seen.loss).toEqual({ kind: 'checking' })
  await answer(['src/billing.ts'])
  expect(seen.loss).toMatchObject({ kind: 'known', changeCount: 1 })
  act(() => confirm.unmount())
  queries.clear()
})

it('drops an answer asked for before the app was left', async () => {
  const { fake, queries, seen, pass, open, answer } = openedConfirms()
  const confirm = await open()
  const asked = fake.requests.splice(0)
  await pass(3000)
  expect(seen.loss).toEqual({ kind: 'unchecked' })

  act(() => focusManager.setFocused(false))
  await pass(60_000)
  act(() => focusManager.setFocused(true))
  await pass(0)
  const askedAgain = fake.requests.splice(0)
  fake.requests.push(...asked)
  await answer([])
  expect(seen.loss).toEqual({ kind: 'checking' })
  fake.requests.push(...askedAgain)
  await answer(['src/billing.ts'])
  expect(seen.loss).toMatchObject({ kind: 'known', changeCount: 1 })
  act(() => confirm.unmount())
  queries.clear()
})
