import { expect, it } from 'vitest'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import { stopConfirmedOlderHostSessions } from './daemon-session-stop'

function host(protocolVersion: number, live: Record<string, string>, unreachable = false) {
  const adapter = {
    protocolVersion,
    listSessions: async () => {
      if (unreachable) {
        throw new Error('unreachable')
      }
      return Object.entries(live).map(([sessionId, incarnationId]) => ({
        sessionId,
        incarnationId
      }))
    },
    shutdown: async (id: string) => void delete live[id]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopping reads only these members.
  return { live, adapter: adapter as unknown as DaemonPtyAdapter }
}

it('stops only confirmed terminals an older host still owns', async () => {
  const current = host(75, { reused: 'a', moved: 'a' })
  const older = host(71, { reused: 'a', respawned: 'b', unconfirmed: 'a' })
  const silent = host(18, { hidden: 'a' }, true)
  const confirm = (sessionId: string, protocolVersion: number) => ({
    sessionId,
    protocolVersion,
    incarnationId: 'a'
  })

  const result = await stopConfirmedOlderHostSessions(
    [current.adapter, older.adapter, silent.adapter],
    75,
    [
      confirm('reused', 71),
      confirm('respawned', 71),
      confirm('moved', 71),
      confirm('moved', 75),
      confirm('hidden', 18)
    ]
  )

  expect(Object.keys(current.live)).toEqual(['reused', 'moved'])
  expect(Object.keys(older.live)).toEqual(['respawned', 'unconfirmed'])
  expect(Object.keys(silent.live)).toEqual(['hidden'])
  expect(result).toEqual({ killedCount: 1, remainingCount: 1 })
})
