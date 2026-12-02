import { describe, expect, it, vi } from 'vitest'
import { DaemonRequestRouter } from './daemon-request-router'
import { SessionNotFoundError } from '../protocol/daemon-errors'
import {
  describeTerminalExitCause,
  resolveUnreportedExitCause,
  type TerminalExitCause
} from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

type ExitEvent = { payload: { code: number; cause?: TerminalExitCause } }

describe('exit causes the daemon reports', () => {
  it('a write to a session the host lost reads as host loss, not an unconfirmed stop', async () => {
    const events: ExitEvent[] = []
    const options = {
      host: {
        write: (sessionId: string) => {
          throw new SessionNotFoundError(sessionId)
        }
      },
      attachments: { recordInput: () => {}, clearInput: () => {} },
      connections: { get: () => ({ clientId: 'client', streamSocket: {} }) },
      streamDataBatcher: {
        enqueueControlEvent: (_client: string, _session: string, event: ExitEvent) =>
          events.push(event),
        flush: () => {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a write reads only these collaborators.
    const router = new DaemonRequestRouter(options as never)
    await expect(
      router.route('client', { id: 'r1', type: 'write', payload: { sessionId: 's1', data: 'x' } })
    ).rejects.toThrow(SessionNotFoundError)
    const [exit] = events
    // As the runtime reads it: a missing cause falls back to the bare code.
    const recorded = exit.payload.cause ?? resolveUnreportedExitCause(exit.payload.code)
    expect(describeTerminalExitCause(recorded)).toBe(
      'Agent process lost; its terminal host or session is gone'
    )
  })

  it('a bare -1 with no producer cause still reads as an unconfirmed stop', () => {
    expect(resolveUnreportedExitCause(-1)).toEqual({ kind: 'unknown', reason: 'stop_unverified' })
  })
})

describe('live-handover export admission fence', () => {
  const handoverOptions = (relaysIdle: boolean) => {
    const client = { clientId: 'client', streamSocket: {}, controlSocket: {} }
    const exportSessions = vi.fn(async () => ({ exported: 1, sessionIds: ['s1'] }))
    const retireAfterIdleReply = vi.fn()
    return {
      exportSessions,
      retireAfterIdleReply,
      options: {
        host: { exportSessions, listSessions: () => [] },
        connections: { get: () => client, size: 1, hasOnlyTransportsFor: () => true },
        admission: { inFlight: 0 },
        relays: { idle: () => relaysIdle },
        lifecycle: { retireAfterIdleReply },
        log: { log: () => {} }
      }
    }
  }
  const exportRequest = {
    id: 'r1',
    type: 'exportSessions',
    payload: { targetSocketPath: '/tmp/t.sock', targetToken: 'tok', retire: true }
  } as const

  it('a retire export refuses before moving sessions while chat relays are live', async () => {
    const { options, exportSessions } = handoverOptions(false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: export reads only these collaborators.
    const router = new DaemonRequestRouter(options as never)
    await expect(router.route('client', exportRequest)).rejects.toThrow(/refusing handover export/)
    expect(exportSessions).not.toHaveBeenCalled()
  })

  it('a retire export retires the drained incumbent with the same reply', async () => {
    const { options, retireAfterIdleReply } = handoverOptions(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: export reads only these collaborators.
    const router = new DaemonRequestRouter(options as never)
    await expect(router.route('client', exportRequest)).resolves.toEqual({
      exported: 1,
      sessionIds: ['s1'],
      retiring: true
    })
    expect(retireAfterIdleReply).toHaveBeenCalledOnce()
  })
})
