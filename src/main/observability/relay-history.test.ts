import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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

it('flushes a start once when quit races the initial history read', async () => {
  vi.resetModules()
  const history = await import('./relay-history')
  const file = join(mkdtempSync(join(tmpdir(), 'relay-history-')), 'history.json')
  const opening = history.openRelayHistory(file)
  await history.flushRelayHistory()
  await opening
  const saved: Entry[] = JSON.parse(readFileSync(file, 'utf8'))
  expect(saved.map((entry) => entry.event)).toEqual(['app-started'])
})

it('lets shutdown finish after 500 ms even with history still opening', async () => {
  vi.resetModules()
  const gate = Promise.withResolvers<void>()
  vi.doMock('node:fs/promises', async (importOriginal) => ({
    ...(await importOriginal<typeof import('node:fs/promises')>()),
    rm: () => gate.promise
  }))
  try {
    const history = await import('./relay-history')
    const { shutdownObservability } = await import('./index')
    const file = join(mkdtempSync(join(tmpdir(), 'relay-history-')), 'history.json')
    const opening = history.openRelayHistory(file)
    let finished = false
    const quit = shutdownObservability().then(() => {
      finished = true
    })
    await vi.advanceTimersByTimeAsync(499)
    expect(finished).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await quit
    gate.resolve()
    await opening
    await history.flushRelayHistory()
  } finally {
    gate.resolve()
    vi.doUnmock('node:fs/promises')
  }
})

it('does no history file work on shutdown without local consent', async () => {
  vi.resetModules()
  vi.stubEnv('ORCA_DIAGNOSTICS_DISABLED', '1')
  const access = vi.fn()
  vi.doMock('node:fs/promises', async (importOriginal) => ({
    ...(await importOriginal<typeof import('node:fs/promises')>()),
    rm: access,
    stat: access,
    readFile: access,
    writeFile: access
  }))
  try {
    const { resolveObservabilityConsent, shutdownObservability } = await import('./index')
    expect(resolveObservabilityConsent().localFileEnabled).toBe(false)
    await shutdownObservability()
    expect(access).not.toHaveBeenCalled()
  } finally {
    vi.doUnmock('node:fs/promises')
    vi.unstubAllEnvs()
  }
})
