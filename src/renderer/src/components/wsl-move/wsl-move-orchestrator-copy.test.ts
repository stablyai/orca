import { describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'

const replaced = (unreachable?: true): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state: { kind: 'distro-replaced', ...(unreachable ? { unreachable } : {}) },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0
})

describe('R38 status line', () => {
  it('tells the user to start a distro the Move could not reach', () => {
    expect(wslMoveOrchestratorLine(replaced(true))).toEqual({
      kind: 'distro-replaced',
      text: "Couldn't reach Ubuntu. Start it, then choose Move to host again."
    })
    expect(wslMoveOrchestratorLine(replaced())?.text).toContain('was replaced or restored')
  })
})
