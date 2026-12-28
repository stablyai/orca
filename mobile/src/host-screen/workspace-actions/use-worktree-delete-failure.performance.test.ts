// Perf contract: each cleanup reads the open connections once, however many failures wait, and never without one.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import {
  RpcClientContext,
  type RpcClientContextValue
} from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { useWorktreeDeleteFailure } from './use-worktree-delete-failure'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

it('reads the open connections once for many failures', () => {
  const client = mountFixture<RpcClient>({})
  let reads = 0
  const connections = mountFixture<RpcClientContextValue>({
    getAllClients: () => {
      reads++
      return [{ hostId: 'host', client }]
    }
  })
  let failures: ReturnType<typeof useWorktreeDeleteFailure> | undefined
  const Screen = () => {
    failures = useWorktreeDeleteFailure(client)
    return null
  }
  let screen: ReactTestRenderer | undefined
  act(() => {
    screen = create(
      createElement(RpcClientContext.Provider, { value: connections }, createElement(Screen))
    )
  })
  expect(reads).toBe(0)
  act(() => {
    for (let count = 0; count < 20; count++) {
      const item = mountFixture<Worktree>({ worktreeId: `repo-1::/w/${count}`, repo: 'acme' })
      failures?.reportDeleteFailure(client, item, { message: 'Git is busy' })
    }
  })
  expect(reads).toBe(1)
  act(() => screen?.unmount())
})
