// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { useFloatingWorkspacePanel } from './use-floating-workspace-panel'

describe('useFloatingWorkspacePanel (REVIEW-56155 LOW 12)', () => {
  const prevApi = window.api
  const prevSettings = useAppStore.getState().settings
  const prevOpen = useAppStore.getState().floatingWorkspacePanelOpen

  beforeEach(() => {
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-2',
          windowNumber: 2,
          claims: [
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: FLOATING_TERMINAL_WORKTREE_ID
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, FLOATING_TERMINAL_WORKTREE_ID)]: 'win-2'
      }
    })
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial settings fixture for floating panel hook test.
      settings: { ...prevSettings, floatingTerminalEnabled: true } as never,
      floatingWorkspacePanelOpen: false
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    Object.defineProperty(window, 'api', { value: prevApi, configurable: true, writable: true })
    useAppStore.setState({ settings: prevSettings, floatingWorkspacePanelOpen: prevOpen })
  })

  it('shows an error toast instead of failing silently when claiming the floating terminal fails', async () => {
    const runtimeCall = vi.fn(async () => ({ ok: false }))
    Object.defineProperty(window, 'api', {
      value: {
        ownership: { windowKey: MAIN_WINDOW_KEY, windowKind: 'main' },
        runtime: { call: runtimeCall }
      },
      configurable: true,
      writable: true
    })
    const toastErrorSpy = vi.spyOn(toast, 'error').mockReturnValue('err-toast')

    const { result } = renderHook(() => useFloatingWorkspacePanel())
    act(() => {
      result.current.setOpenWithFocus(true)
    })

    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith('Could not move floating terminal to this window.')
    })
    expect(useAppStore.getState().floatingWorkspacePanelOpen).toBe(false)
  })
})
