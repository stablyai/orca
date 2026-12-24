// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => {
  const calls: { method: string; params: unknown }[] = []
  return { calls }
})
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    rpc.calls.push({ method, params })
    throw new Error('stop after the request is built')
  }
}))

import { useAppStore } from '@/store'

describe('addRepoPath on a WSL host', () => {
  beforeEach(() => {
    rpc.calls.length = 0
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it('forwards the explicit Windows-drive exemption for a folder', async () => {
    await useAppStore.getState().addRepoPath('/mnt/c/src/app', 'folder', {
      runtimeEnvironmentId: 'wsl-env',
      allowWindowsDrive: true
    })
    expect(rpc.calls).toEqual([
      {
        method: 'repo.add',
        params: { path: '/mnt/c/src/app', kind: 'folder', allowWindowsDrive: true }
      }
    ])
  })

  it('never sends it for a Git project', async () => {
    await useAppStore.getState().addRepoPath('/mnt/c/src/app', 'git', {
      runtimeEnvironmentId: 'wsl-env',
      allowWindowsDrive: true
    })
    expect(rpc.calls[0]).toEqual({
      method: 'repo.add',
      params: { path: '/mnt/c/src/app', kind: 'git' }
    })
  })
})
