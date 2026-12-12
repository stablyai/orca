// @vitest-environment happy-dom
// A move's progress reaches both the run adoption and the focus give-back.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveProgressEvent } from '../../../../shared/wsl-move/wsl-move-driver-types'

const { adoptWslMoveProgress, restoreWslMoveFocus } = vi.hoisted(() => ({
  adoptWslMoveProgress: vi.fn(),
  restoreWslMoveFocus: vi.fn()
}))

vi.mock('@/store/index', () => {
  const state = { activeWorktreeId: null }
  return {
    useAppStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
      getState: () => state
    })
  }
})
vi.mock('./wsl-move-dialog-store', () => ({
  useWslMoveDialogStore: (select: (s: { dialog: { stage: string } }) => unknown) =>
    select({ dialog: { stage: 'closed' } })
}))
vi.mock('./wsl-move-orchestrator-status', () => ({
  followWslMoveOrchestratorStatus: () => () => {}
}))
vi.mock('./wsl-move-run-adoption', () => ({ adoptWslMoveProgress }))
vi.mock('./wsl-move-focus-restore', () => ({ restoreWslMoveFocus }))
vi.mock('../dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => vi.fn()
}))
vi.mock('./use-wsl-move-quit-guard', () => ({ useWslMoveQuitGuard: () => {} }))

import WslMoveDialogController from './WslMoveDialogController'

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
})
