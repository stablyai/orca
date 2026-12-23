import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { collectBundle } from './bundle'
import { openRelayHistory, recordRelayHistory, relayHistoryRecord } from './relay-history'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

type Entry = { at: string; event: string; code?: string; count?: number; firstAt?: string }

function bundledHistory(directory: string): { status: unknown; entries: Entry[] } {
  const { payload } = collectBundle({
    traceFilePath: join(directory, 'none.ndjson'),
    maxFiles: 1,
    appVersion: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    osRelease: '1',
    orcaChannel: 'dev',
    relayHistoryRecord: relayHistoryRecord() ?? undefined
  })
  return JSON.parse(payload.split('\n')[1]!)
}

it('keeps the last drops with their times across a restart, bounded and free of private text', () => {
  const directory = mkdtempSync(join(tmpdir(), 'relay-history-'))
  const file = join(directory, 'logs', 'relay-history.json')
  vi.setSystemTime('2026-01-02T03:00:00Z')
  openRelayHistory(file)
  recordRelayHistory('status', 'registered')
  vi.setSystemTime('2026-01-02T04:00:00Z')
  recordRelayHistory('control-closed', '1006')
  for (let i = 0; i < 100; i++) {
    recordRelayHistory('status', 'offline')
    recordRelayHistory('reconnect-failed', 'director_token_exchange_503')
  }
  recordRelayHistory('reconnect-failed', 'no route to https://person@host.example/?token=abc')
  vi.advanceTimersByTime(1_000)

  openRelayHistory(file)
  const { status, entries } = bundledHistory(directory)
  expect(status).toEqual({ code: 'offline', since: '2026-01-02T04:00:00.000Z' })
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
    recordRelayHistory('status', 'registered')
    recordRelayHistory('status', 'offline')
  }
  expect(bundledHistory(directory).entries).toHaveLength(50)

  writeFileSync(file, '[{"at":"x","event":"Free text"}, 3, null]')
  openRelayHistory(file)
  expect(bundledHistory(directory).entries).toHaveLength(1)
})
