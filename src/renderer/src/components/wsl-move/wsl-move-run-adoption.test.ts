// Orca's own move runs while the user is away: its progress never opens the move dialog.
import { describe, expect, it, vi } from 'vitest'

vi.mock('./wsl-move-slept-pane-bindings', () => ({ collectWslMoveSleptPaneBindings: () => [] }))

import { getWslMoveDialog, setWslMoveDialog } from './wsl-move-dialog-store'
import { adoptWslMoveProgress } from './wsl-move-run-adoption'

describe("a move's progress this window did not start", () => {
  it("opens the dialog for the user's own move, never for Orca's", () => {
    setWslMoveDialog({ stage: 'closed' })
    adoptWslMoveProgress({ distro: 'Ubuntu', step: 'pausing-terminals', initiator: 'auto' })
    expect(getWslMoveDialog().stage).toBe('closed')
    adoptWslMoveProgress({ distro: 'Ubuntu', step: 'pausing-terminals', initiator: 'user' })
    expect(getWslMoveDialog()).toMatchObject({ stage: 'running', adopted: true })
  })
})
