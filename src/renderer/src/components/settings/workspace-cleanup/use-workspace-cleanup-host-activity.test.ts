// @vitest-environment happy-dom

import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { useWorkspaceCleanupHostActivity } from './use-workspace-cleanup-host-activity'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const owner = { kind: 'environment', environmentId: 'box' } as const
const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }

describe('the matches preview after a temporary host error', () => {
  it('says it failed and reads the matches again on retry', async () => {
    let previews = 0
    callRuntimeRpc.mockImplementation(async (_target, method) => {
      if (method !== 'workspaceCleanup.preview') {
        return { running: false, runs: [] }
      }
      previews += 1
      if (previews === 1) {
        throw new Error('host unreachable')
      }
      return { evaluatedAt: 1, rows: [] }
    })
    const { result } = renderHook(() => useWorkspaceCleanupHostActivity(owner, rules))

    await waitFor(() => expect(result.current.previewFailed).toBe(true))
    expect(result.current.preview).toBeNull()

    act(() => result.current.retryPreview())

    await waitFor(() => expect(result.current.preview).toEqual({ evaluatedAt: 1, rows: [] }))
    expect(result.current.previewFailed).toBe(false)
  })
})
