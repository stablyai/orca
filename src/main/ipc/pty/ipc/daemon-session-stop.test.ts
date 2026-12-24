import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DaemonPtyAdapter } from '../../../daemon/providers/adapter/daemon-pty-adapter'
import { stopConfirmedOlderHostSessions } from './daemon-session-stop'

type HostBehavior = 'answers' | 'silent' | 'retiresWhenEmpty'

function host(
  protocolVersion: number,
  live: Record<string, string>,
  behavior: HostBehavior = 'answers'
) {
  const hasRetired = () => behavior === 'retiresWhenEmpty' && Object.keys(live).length === 0
  const adapter = {
    protocolVersion,
    listSessions: async () => {
      if (behavior === 'silent' || hasRetired()) {
        throw new Error('unreachable')
      }
      return Object.entries(live).map(([sessionId, incarnationId]) => ({
        sessionId,
        incarnationId
      }))
    },
    hasRetiredForIdle: hasRetired,
    shutdown: async (id: string) => void delete live[id]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopping reads only these members.
  return { live, adapter: adapter as unknown as DaemonPtyAdapter }
}

const confirm = (sessionId: string, protocolVersion: number) => ({
  sessionId,
  protocolVersion,
  incarnationId: 'a'
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

async function stopOlderHostSessions(
  ...args: Parameters<typeof stopConfirmedOlderHostSessions>
): ReturnType<typeof stopConfirmedOlderHostSessions> {
  const stopping = stopConfirmedOlderHostSessions(...args)
  await vi.runAllTimersAsync()
  return stopping
}

it('stops only confirmed terminals an older host still owns', async () => {
  const current = host(75, { reused: 'a', moved: 'a' })
  const older = host(71, { reused: 'a', respawned: 'b', unconfirmed: 'a' })
  const silent = host(18, { hidden: 'a' }, 'silent')

  const result = await stopOlderHostSessions([current.adapter, older.adapter, silent.adapter], 75, [
    confirm('reused', 71),
    confirm('respawned', 71),
    confirm('moved', 71),
    confirm('moved', 75),
    confirm('hidden', 18)
  ])

  expect(Object.keys(current.live)).toEqual(['reused', 'moved'])
  expect(Object.keys(older.live)).toEqual(['respawned', 'unconfirmed'])
  expect(Object.keys(silent.live)).toEqual(['hidden'])
  expect(result).toEqual({ killedCount: 1, remainingCount: 1, listingIncomplete: true })
})

it('counts a terminal as stopped when its emptied host retires', async () => {
  const retiring = host(71, { last: 'a' }, 'retiresWhenEmpty')

  const result = await stopOlderHostSessions([retiring.adapter], 75, [confirm('last', 71)])

  expect(result).toEqual({ killedCount: 1, remainingCount: 0 })
})

it('reports an older host that could not list its terminals', async () => {
  const answering = host(74, { shown: 'a' })
  const silent = host(70, { neverShown: 'a' }, 'silent')

  const result = await stopOlderHostSessions([answering.adapter, silent.adapter], 75, [
    confirm('shown', 74)
  ])

  expect(result).toEqual({ killedCount: 1, remainingCount: 0, listingIncomplete: true })
})
