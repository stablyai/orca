// Data loss: a clean answer kept from an earlier look must not turn Delete on while the computer is
// still being asked again, since an agent may have written files since.
import { QueryClientProvider } from '@tanstack/react-query'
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
  vi.useRealTimers()
})

it('waits for a new answer when the workspace was clean the last time it was asked about', async () => {
  vi.useFakeTimers()
  const fake = createFakeRpcClient()
  const queries = createOrcaQueryClient()
  const row = mountFixture<Worktree>({ worktreeId: 'repo-1::/w/feature', branch: 'feature' })
  let loss: WorkspaceDeleteLoss | undefined
  const Question = () => {
    loss = useWorkspaceDeleteLoss({ hostId: 'h', rowClient: fake, routeHost: undefined, row })
    return null
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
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

  const first = await open()
  await answer([])
  expect(loss).toMatchObject({ kind: 'known', changeCount: 0 })
  act(() => first.unmount())
  await pass(20_000)

  const second = await open()
  expect(loss).toEqual({ kind: 'checking' })
  await pass(2000)
  expect(loss).toEqual({ kind: 'unchecked' })
  await answer(['src/billing.ts'])
  expect(loss).toMatchObject({ kind: 'known', changeCount: 1 })
  act(() => second.unmount())
  queries.clear()
})
