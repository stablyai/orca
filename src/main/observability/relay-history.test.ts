import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { collectBundle } from './bundle'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

// A fresh module is a fresh app process.
async function startApp(file: string) {
  vi.resetModules()
  const history = await import('./relay-history')
  await history.openRelayHistory(file)
  return history
}

type Entry = { at: string; event: string; code?: string; count?: number; firstAt?: string }

function bundledHistory(
  record: Record<string, unknown> | null,
  directory: string
): { status: unknown; entries: Entry[] } {
  const { payload } = collectBundle({
    traceFilePath: join(directory, 'none.ndjson'),
    maxFiles: 1,
    appVersion: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    osRelease: '1',
    orcaChannel: 'dev',
    relayHistoryRecord: record ?? undefined
  })
  return JSON.parse(payload.split('\n')[1]!)
}

it('keeps the last drops with their times across a restart, bounded and free of private text', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'relay-history-'))
  const file = join(directory, 'logs', 'relay-history.json')
  vi.setSystemTime('2026-01-02T03:00:00Z')
  const first = await startApp(file)
  first.recordRelayHistory('status', 'registered')
  vi.setSystemTime('2026-01-02T04:00:00Z')
  first.recordRelayHistory('control-closed', '1006')
  for (let i = 0; i < 100; i++) {
    first.recordRelayHistory('status', 'offline')
    first.recordRelayHistory('reconnect-failed', 'director_token_exchange_503')
  }
  first.recordRelayHistory('reconnect-failed', 'no route to https://person@host.example/?token=abc')
  const { status } = bundledHistory(first.relayHistoryRecord(), directory)
  expect(status).toEqual({ code: 'offline', since: '2026-01-02T04:00:00.000Z' })
  await first.flushRelayHistory()

  const second = await startApp(file)
  const { entries } = bundledHistory(second.relayHistoryRecord(), directory)
  expect(entries.map(({ event, code, count }) => [event, code, count])).toEqual([
    ['app-started', undefined, undefined],
    ['status', 'registered', undefined],
    ['control-closed', '1006', undefined],
    ['status', 'offline', undefined],
    ['reconnect-failed', 'director_token_exchange_503', 100],
    ['reconnect-failed', 'other', undefined],
    ['app-started', undefined, undefined]
  ])
  expect(entries[2]!.at).toBe('2026-01-02T04:00:00.000Z')
  expect(readFileSync(file, 'utf8')).not.toMatch(/example|person|token=/)

  for (let i = 0; i < 100; i++) {
    second.recordRelayHistory('status', 'registered')
    second.recordRelayHistory('status', 'offline')
  }
  expect(bundledHistory(second.relayHistoryRecord(), directory).entries).toHaveLength(50)
})

it('keeps no made-up name, neither when written nor when read back', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'relay-history-'))
  const file = join(directory, 'relay-history.json')
  const first = await startApp(file)
  first.recordRelayHistory('reconnect-failed', 'control_error_alice_9876')
  first.recordRelayHistory('control-closed', 'alice_9876')
  await first.flushRelayHistory()
  expect(readFileSync(file, 'utf8')).not.toContain('alice')

  const at = '2026-01-02T03:00:00.000Z'
  writeFileSync(
    file,
    JSON.stringify([
      { at, event: 'alice_9876', code: '1006' },
      { at, event: 'reconnect-failed', code: 'control_error_alice_9876', name: 'alice_9876' }
    ])
  )
  const second = await startApp(file)
  const { entries } = bundledHistory(second.relayHistoryRecord(), directory)
  expect(entries.slice(0, 2)).toEqual([
    { at, event: 'other', code: '1006' },
    { at, event: 'reconnect-failed', code: 'other' }
  ])
})

it('skips one damaged entry, ignores an oversized file and removes a leftover draft', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'relay-history-'))
  const file = join(directory, 'relay-history.json')
  const kept = { at: '2026-01-02T03:00:00.000Z', event: 'control-closed', code: '1006' }
  writeFileSync(file, JSON.stringify([{ ...kept, count: {} }, kept]))
  writeFileSync(`${file}.tmp`, 'half a sav')
  const events = async (): Promise<string[]> =>
    bundledHistory((await startApp(file)).relayHistoryRecord(), directory).entries.map(
      ({ event }) => event
    )
  expect(await events()).toEqual(['control-closed', 'app-started'])
  expect(existsSync(`${file}.tmp`)).toBe(false)

  writeFileSync(file, JSON.stringify([kept]) + ' '.repeat(64 * 1024))
  expect(await events()).toEqual(['app-started'])
})

it('keeps the time of every start, also when nothing else happened in between', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'relay-history-'))
  const file = join(directory, 'relay-history.json')
  const times = ['2026-01-02T03:00:00.000Z', '2026-01-02T04:00:00.000Z']
  let last: Record<string, unknown> | null = null
  for (const time of times) {
    vi.setSystemTime(time)
    const history = await startApp(file)
    history.recordRelayHistory('status', 'offline')
    await history.flushRelayHistory()
    last = history.relayHistoryRecord()
  }
  const { status, entries } = bundledHistory(last, directory)
  expect(entries.map(({ at, event }) => [at, event])).toEqual(
    times.flatMap((at) => [
      [at, 'app-started'],
      [at, 'status']
    ])
  )
  expect(status).toEqual({ code: 'offline', since: times[1] })
})
