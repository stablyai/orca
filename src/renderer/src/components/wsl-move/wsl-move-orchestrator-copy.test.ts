import { describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorLine, type WslMoveLineHost } from './wsl-move-orchestrator-copy'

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

describe('status line of a move that waits for its host', () => {
  const off: WslMoveLineHost = { connection: 'off', connectOnLaunch: false }
  const pending = { kind: 'pending' } as const
  const refused = {
    kind: 'backoff',
    nextAttemptAt: 1,
    reason: 'wsl_move_host_unavailable',
    error: 'Command "mkdir -p "$HOME/.orca"" failed (exit 1): mkdir: Permission denied'
  } as const
  const lineOf = (
    state: WslMoveOrchestratorRecord['state'],
    host: WslMoveLineHost,
    userAsked = true
  ) =>
    wslMoveOrchestratorLine(
      { ...replaced(), state, ...(userAsked ? { userAsked } : {}) },
      undefined,
      host
    )

  it.each<[string, WslMoveOrchestratorRecord['state'], WslMoveLineHost, boolean, string | null]>([
    ["the user's, Connect on launch off", pending, off, true, 'waiting'],
    ["Orca's own", pending, off, false, null],
    ["the user's, Connect on launch on", pending, { ...off, connectOnLaunch: true }, true, null],
    ['parked', { kind: 'parked', reason: 'attempts-exhausted' }, off, true, 'paused']
  ])('%s', (_label, state, host, userAsked, kind) => {
    expect(lineOf(state, host, userAsked)?.kind ?? null).toBe(kind)
  })

  it('does not call a move held up by an earlier one a failed try', () => {
    const heldUp = {
      kind: 'backoff',
      nextAttemptAt: 1,
      reason: 'wsl_move_already_in_flight',
      waits: 1
    } as const
    expect(lineOf(heldUp, { ...off, connection: 'connected' })).toBeNull()
    expect(lineOf(heldUp, off)?.text).toContain('Connect on launch is off')
  })

  it.each(['off', 'connected'] as const)(
    'gives the reason of a failed connect without its command (host %s)',
    (connection) => {
      const line = lineOf(refused, { ...off, connection })
      expect(line).toMatchObject({ detail: 'mkdir: Permission denied' })
      expect(line?.text).not.toContain('Connect on launch')
    }
  )
})
