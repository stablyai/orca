// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getTaskFolderStatus: vi.fn()
}))

vi.mock('@/runtime/source-control/git/runtime-task-folder-client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, getTaskFolderStatus: mocks.getTaskFolderStatus }
})

import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import { useTaskFolderStatus } from './use-task-folder-status'

const STATUS_WRAPPER =
  "Error invoking remote method 'projects:getMultiRepoStatus': Error: Access denied: path is outside authorized workspace roots"
const MEMBERS: readonly TaskFolderMemberCheckout[] = []

describe('task folder status IPC error detail', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the host reason without the Electron IPC wrapper', async () => {
    mocks.getTaskFolderStatus.mockRejectedValue(new Error(STATUS_WRAPPER))
    const route = { target: { kind: 'local' }, worktreeId: 'wt', hostId: null } as const
    const { result } = renderHook(() => useTaskFolderStatus(route, '/tmp/task-folder', MEMBERS))

    await waitFor(() =>
      expect(result.current.failure).toEqual({
        kind: 'failed',
        reason: 'Access denied: path is outside authorized workspace roots'
      })
    )
    expect(mocks.getTaskFolderStatus).toHaveBeenCalledTimes(1)
  })
})
