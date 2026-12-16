import { describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslAddHostSaysAutoMove } from './wsl-host-auto-move-copy'

const record = (state: WslMoveOrchestratorRecord['state']): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state,
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0
})
const on = { autoMovesBridgeProjects: true, optedIn: true, choicesLoaded: true }

describe('the Add WSL distro auto-move copy', () => {
  it('shows for a distro that never answered, with Stage 2 on and the user opted in', () => {
    expect(wslAddHostSaysAutoMove({ ...on, record: undefined })).toBe(true)
    expect(wslAddHostSaysAutoMove({ ...on, record: record({ kind: 'pending' }) })).toBe(true)
  })

  it("never shows for a distro parked with Not now or Don't ask again", () => {
    const notNow = record({ kind: 'parked', reason: 'not-now', until: 1 })
    const declined = record({ kind: 'parked', reason: 'declined', cause: 'not-asked' })
    expect(wslAddHostSaysAutoMove({ ...on, record: notNow })).toBe(false)
    expect(wslAddHostSaysAutoMove({ ...on, record: declined })).toBe(false)
  })

  it('never shows with Stage 2 off, the user not opted in, or the choices unread', () => {
    expect(
      wslAddHostSaysAutoMove({ ...on, autoMovesBridgeProjects: false, record: undefined })
    ).toBe(false)
    expect(wslAddHostSaysAutoMove({ ...on, optedIn: false, record: undefined })).toBe(false)
    expect(wslAddHostSaysAutoMove({ ...on, choicesLoaded: false, record: undefined })).toBe(false)
  })

  it("shows for a Remove's or release's decline the Add takes back, but not once answered", () => {
    for (const cause of ['removed', 'released-here'] as const) {
      const declined = record({ kind: 'parked', reason: 'declined', cause })
      expect(wslAddHostSaysAutoMove({ ...on, record: declined })).toBe(true)
      const answered = { ...declined, answer: { choice: 'not-now' as const, until: 1 } }
      expect(wslAddHostSaysAutoMove({ ...on, record: answered })).toBe(false)
    }
  })
})
