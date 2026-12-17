// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useAddRepoHostScopedReset } from './use-add-repo-host-scoped-reset'

type Hosts = { selectedHostId: ExecutionHostId | null; requestedHostId: ExecutionHostId }
const LOCAL = LOCAL_EXECUTION_HOST_ID
const WSL_HOST = toRuntimeExecutionHostId('wsl')

function renderReset(initialProps: Hosts) {
  const resets = {
    setStep: vi.fn(),
    setIsAdding: vi.fn(),
    setAddProjectBusyLabel: vi.fn(),
    resetLocalFolderFlow: vi.fn(),
    resetServerPathFlow: vi.fn(),
    resetCloneFlow: vi.fn(),
    detachCloneToBackground: vi.fn(),
    resetCreateDefaultState: vi.fn(),
    resetCreateState: vi.fn(),
    resetRemoteState: vi.fn(),
    resetNestedImportFlow: vi.fn(),
    resetNestedRepoReviewState: vi.fn()
  }
  const hook = renderHook(
    (hostSelection: Hosts) => useAddRepoHostScopedReset({ isOpen: true, hostSelection, ...resets }),
    { initialProps }
  )
  return { ...resets, rerender: hook.rerender }
}

describe('the add dialog host-scoped reset', () => {
  it('keeps an in-flight local add when the selected host only settles', () => {
    const reset = renderReset({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    reset.rerender({ selectedHostId: null, requestedHostId: LOCAL })
    reset.rerender({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    expect(reset.resetServerPathFlow).toHaveBeenCalledTimes(2)
    expect(reset.resetLocalFolderFlow).not.toHaveBeenCalled()
  })

  it('cancels it when the user chooses another host', () => {
    const reset = renderReset({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    reset.rerender({ selectedHostId: WSL_HOST, requestedHostId: WSL_HOST })
    expect(reset.resetLocalFolderFlow).toHaveBeenCalledTimes(1)
  })

  it('treats a settle after re-picking the already selected host as a settle', () => {
    // A pending WSL host leaves the fallback (local) selected; the user then picks local.
    const reset = renderReset({ selectedHostId: LOCAL, requestedHostId: WSL_HOST })
    reset.rerender({ selectedHostId: LOCAL, requestedHostId: LOCAL })
    reset.rerender({ selectedHostId: null, requestedHostId: LOCAL })
    expect(reset.resetServerPathFlow).toHaveBeenCalledTimes(1)
    expect(reset.resetLocalFolderFlow).not.toHaveBeenCalled()
  })
})
