// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

type RpcCall = { method: string; options: unknown }

const rpc = vi.hoisted(() => {
  const calls: RpcCall[] = []
  return { calls }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, _params: unknown, options: unknown) => {
    rpc.calls.push({ method, options })
    return { resolvedPath: '/home/me', entries: [], pathFlavor: 'posix' }
  }
}))

import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import { useRemoteFileBrowserListing } from './use-remote-file-browser-listing'

describe('host folder browser listings', () => {
  beforeEach(() => {
    rpc.calls.length = 0
  })

  it('carries the user act, so a stopped WSL host the user browses can wake', async () => {
    const { result } = renderHook(() => useRemoteFileBrowserListing(undefined, 'wsl-env'))

    await result.current.fetchListing('~')

    expect(rpc.calls).toEqual([
      { method: 'files.browseServerDir', options: { timeoutMs: 15_000, wake: true } }
    ])
  })

  it('leaves other directory reads to the gesture rule, so they never force a wake', async () => {
    await browseRuntimeServerDirectory('wsl-env', '~')

    expect(rpc.calls).toEqual([{ method: 'files.browseServerDir', options: { timeoutMs: 15_000 } }])
  })
})
