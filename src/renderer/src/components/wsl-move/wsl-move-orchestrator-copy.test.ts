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

describe('status line for a gone, replaced or restored distro', () => {
  it('tells the user to start a distro the Move could not reach', () => {
    expect(wslMoveOrchestratorLine(replaced(true))).toEqual({
      kind: 'distro-replaced',
      text: "Couldn't reach Ubuntu. Start it, then choose Move to host again."
    })
    expect(wslMoveOrchestratorLine(replaced())?.text).toContain('was replaced or restored')
  })

  it('says why a Move to host stopped before changing anything', () => {
    const failed = (reason: 'folders-unreadable' | 'registry-unreadable' | 'move-running') =>
      wslMoveOrchestratorLine({ ...replaced(), state: { kind: 'distro-replaced', failed: reason } })
        ?.text
    expect(failed('folders-unreadable')).toBe(
      "Couldn't check which project folders are in Ubuntu, so nothing was moved. Try Move to host again."
    )
    expect(failed('registry-unreadable')).toContain("Couldn't read Windows' list of WSL distros")
    expect(failed('move-running')).toContain('already running')
  })
})
