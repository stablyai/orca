import { expect, it } from 'vitest'
import { Session } from './session'
import { releaseSessionIdleHandover, reserveSessionIdleHandover } from './session-idle-handover'

it('reserves the exact session against input and attachment without terminating it', () => {
  const writes: string[] = []
  const session = new Session({
    sessionId: 'reserved',
    cols: 80,
    rows: 24,
    shellReadySupported: false,
    subprocess: {
      pid: 100,
      getForegroundProcess: () => 'codex',
      write: (data) => writes.push(data),
      resize: () => {},
      kill: () => {
        throw new Error('must not kill')
      },
      forceKill: () => {
        throw new Error('must not force kill')
      },
      terminateOwnedTree: () => {
        throw new Error('must not terminate')
      },
      signal: () => {
        throw new Error('must not signal')
      },
      onData: () => {},
      onExit: () => {},
      dispose: () => {}
    }
  })
  const viewer = { onData: () => {}, onExit: () => {} }
  try {
    const token = reserveSessionIdleHandover(session)
    expect(token).not.toBeNull()
    if (!token) {
      throw new Error('missing reservation')
    }
    expect(reserveSessionIdleHandover(session)).toBeNull()
    expect(() => session.write('new task\r')).toThrow('agent_session_handover_in_progress')
    expect(() => session.writeStartupCommand('new task\r')).toThrow(
      'agent_session_handover_in_progress'
    )
    expect(() => session.attachClient(viewer)).toThrow('agent_session_handover_in_progress')
    expect(() => session.writeIdleHandoverQuit(Symbol())).toThrow(
      'agent_session_handover_unavailable'
    )
    expect(writes).toEqual([])
    releaseSessionIdleHandover(session, Symbol())
    expect(() => session.write('still reserved')).toThrow('agent_session_handover_in_progress')
    session.writeIdleHandoverQuit(token)
    session.writeIdleHandoverQuit(token, true)
    expect(writes).toEqual(['/quit', '\r'])
    expect(session.isAlive).toBe(true)
    expect(session.isTerminating).toBe(false)
    releaseSessionIdleHandover(session, token)
    session.write('new task\r')
    const attachment = session.attachClient(viewer)
    expect(reserveSessionIdleHandover(session)).toBeNull()
    session.detachClient(attachment)
  } finally {
    session.dispose()
  }
})
