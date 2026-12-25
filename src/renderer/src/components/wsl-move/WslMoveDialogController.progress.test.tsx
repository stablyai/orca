// @vitest-environment happy-dom
// A move's progress reaches both the run adoption and the focus give-back.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveProgressEvent } from '../../../../shared/wsl-move/wsl-move-driver-types'

const { adoptWslMoveProgress, restoreWslMoveFocus, state } = vi.hoisted(() => {
  const initial: Record<string, unknown> = { activeWorktreeId: null }
  return { adoptWslMoveProgress: vi.fn(), restoreWslMoveFocus: vi.fn(), state: initial }
})

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
    getState: () => state,
    subscribe: () => () => {}
  })
}))
vi.mock('./wsl-move-dialog-store', () => ({
  useWslMoveDialogStore: (select: (s: { dialog: { stage: string } }) => unknown) =>
    select({ dialog: { stage: 'closed' } })
}))
vi.mock('./wsl-move-orchestrator-status', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  followWslMoveOrchestratorStatus: () => () => {}
}))
vi.mock('./wsl-move-run-adoption', () => ({ adoptWslMoveProgress }))
vi.mock('./wsl-move-focus-restore', () => ({ restoreWslMoveFocus }))
vi.mock('../dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => vi.fn()
}))
vi.mock('./use-wsl-move-quit-guard', () => ({ useWslMoveQuitGuard: () => {} }))

import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import WslMoveDialogController from './WslMoveDialogController'
import { useWslBridgeOpenedDistros } from './wsl-bridge-opened-distros'

afterEach(cleanup)

describe('WslMoveDialogController', () => {
  it("hands each move's progress to the run adoption and the focus give-back", () => {
    let listener: ((progress: WslMoveProgressEvent) => void) | null = null
    Object.assign(window, {
      api: {
        wslMove: {
          onProgress: (next: (progress: WslMoveProgressEvent) => void) => {
            listener = next
            return () => {}
          },
          onOrchestratorSleptPanesRequest: () => () => {}
        }
      }
    })
    render(<WslMoveDialogController />)
    const progress: WslMoveProgressEvent = {
      distro: 'Ubuntu',
      step: 'pausing-terminals',
      result: { outcome: 'refused', code: 'wsl_move_pause_failed' }
    }
    listener!(progress)
    expect(adoptWslMoveProgress).toHaveBeenCalledWith(progress)
    expect(restoreWslMoveFocus).toHaveBeenCalledWith(progress)
  })

  it("marks a folder workspace's distro opened, and tells main when the user opens one", () => {
    Object.assign(state, {
      activeWorktreeId: 'folder:notes',
      activeWorkspaceExecutionHostId: null,
      repos: [],
      projectGroups: [],
      folderWorkspaces: [
        {
          id: 'notes',
          projectGroupId: 'group-1',
          executionHostId: 'local',
          folderPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes'
        },
        {
          id: 'plans',
          projectGroupId: 'group-1',
          executionHostId: 'local',
          folderPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\plans'
        }
      ]
    })
    const projectOpened = vi.fn()
    Object.assign(window, {
      api: {
        wslMove: {
          onProgress: () => () => {},
          onOrchestratorSleptPanesRequest: () => () => {},
          orchestratorProjectOpened: projectOpened
        }
      }
    })
    const { rerender } = render(<WslMoveDialogController />)
    expect([...useWslBridgeOpenedDistros.getState().opened]).toEqual(['ubuntu'])
    // The user opens another project of the distro the window restored.
    noteUserWorkspaceSwitch('folder:plans')
    Object.assign(state, { activeWorktreeId: 'folder:plans' })
    rerender(<WslMoveDialogController />)
    noteUserWorkspaceSwitch('folder:notes')
    Object.assign(state, { activeWorktreeId: 'folder:notes' })
    rerender(<WslMoveDialogController />)
    expect(projectOpened.mock.calls).toEqual([
      ['Ubuntu', false],
      ['Ubuntu', true]
    ])
  })
})
