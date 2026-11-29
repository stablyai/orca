import { describe, expect, it, vi } from 'vitest'
import { listPluginRuntimeWorkspaces } from './plugin-host-runtime-workspace-list'

describe('listPluginRuntimeWorkspaces cancellation', () => {
  it('starts no paired-server read once the signal is aborted while the host list loads', async () => {
    const controller = new AbortController()
    const call = vi.fn(async () => ({}))
    const pairedHosts = {
      list: vi.fn(async () => {
        controller.abort()
        return [{ environmentId: 'env1', offline: false }]
      }),
      call
    }
    const result = await listPluginRuntimeWorkspaces(pairedHosts, controller.signal)
    expect(call).not.toHaveBeenCalled()
    expect(result).toEqual({ hosts: [], skipped: [{ hostId: 'runtime:env1', reason: 'error' }] })
  })

  it('does not even list hosts for a signal that is already aborted', async () => {
    const list = vi.fn(async () => [])
    const result = await listPluginRuntimeWorkspaces({ list, call: vi.fn() }, AbortSignal.abort())
    expect(list).not.toHaveBeenCalled()
    expect(result).toEqual({ hosts: [], skipped: [] })
  })
})
