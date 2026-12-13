import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as storage from '../../shared/secure-storage/secure-file-async-write'
import { DesktopReceiptInbox, type ReceiptTarget } from './desktop-receipt-inbox'

let dir: string
let file: string
const create = () => new DesktopReceiptInbox(file, vi.fn(), () => true)
let inbox: DesktopReceiptInbox
const row = (requestId: string, outcome = 'succeeded') => ({
  agent: 'claude',
  requestId,
  targetVersion: '2.1.0',
  outcome,
  retryUsed: false,
  pendingRetry: false,
  retryable: outcome === 'failed'
})
const host = (call: ReceiptTarget['call'], env = 'one', id = 'machine'): ReceiptTarget => ({
  env,
  id,
  current: () => true,
  call
})
const flush = async (ms = 300) => {
  await vi.advanceTimersByTimeAsync(ms)
  await inbox.read()
  await vi.advanceTimersByTimeAsync(0)
}
beforeEach(async () => {
  vi.useFakeTimers()
  dir = await mkdtemp(join(tmpdir(), 'cli-receipts-'))
  file = join(dir, 'state.json')
  inbox = create()
  await inbox.read()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

it('debounces, coalesces a dirty read, and announces a pending-to-terminal transition to one reader', async () => {
  const gate = Promise.withResolvers<unknown>()
  const call = vi
    .fn()
    .mockReturnValueOnce(gate.promise)
    .mockResolvedValue({ token: 'terminal', receipts: [row('a')] })
  const t = host(call)
  await inbox.connect(t.env, t)
  inbox.invalidate('one')
  await vi.advanceTimersByTimeAsync(299)
  expect(call).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  inbox.invalidate('one')
  inbox.invalidate('one')
  gate.resolve({ token: 'pending', receipts: [row('a', 'pending')] })
  await flush(0)
  await flush()
  expect(call).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(750)
  const windows = await Promise.all([inbox.read(), inbox.read()])
  expect(windows.map((s) => s.rows[0].announce)).toEqual([true, false])
  await inbox.connect(t.env, t, 'terminal')
  await vi.advanceTimersByTimeAsync(2000)
  expect(call).toHaveBeenCalledTimes(2)
  inbox = create()
  await inbox.connect(t.env, t, 'terminal')
  expect((await inbox.read()).rows[0]).toMatchObject({ requestId: 'a', announce: false })
  await vi.advanceTimersByTimeAsync(1000)
  expect(call).toHaveBeenCalledTimes(2)
})

it('drops an out-of-order reply after re-pairing and retains only latest display rows', async () => {
  const gate = Promise.withResolvers<unknown>()
  await inbox.connect('one', { ...host(() => gate.promise), pairing: 'old' })
  await vi.advanceTimersByTimeAsync(300)
  const receipts = Array.from({ length: 128 }, (_, i) => row(String(i)))
  const snapshot = { token: 'new', receipts }
  const t = { ...host(async () => snapshot), pairing: 'new' }
  await inbox.connect('one', t)
  gate.resolve({ token: 'old', receipts: [row('stale')] })
  await flush(0)
  expect((await inbox.read()).rows).toEqual([])
  await flush()
  expect((await inbox.read()).rows.map((r) => r.requestId)).toEqual(['127'])
  expect(JSON.parse(await readFile(file, 'utf8')).machines[0].seen).toHaveLength(128)
  receipts.shift()
  receipts.push(row('manual', 'manual'))
  snapshot.token = 'evicted'
  await inbox.connect('one', t, snapshot.token)
  await flush()
  expect((await inbox.read()).rows[0].requestId).toBe('127')
  expect(JSON.parse(await readFile(file, 'utf8')).machines[0].seen).not.toContain('0')
})

it('persists muted completions without replay and removes only the final alias', async () => {
  await inbox.mute(true)
  const call = vi.fn().mockResolvedValue({ token: 'one', receipts: [row('a', 'failed')] })
  await inbox.connect('one', host(call))
  await inbox.connect('two', host(call, 'two'))
  await flush()
  expect(call).toHaveBeenCalledTimes(1)
  await inbox.mute(false)
  await vi.advanceTimersByTimeAsync(800)
  expect((await inbox.read()).rows[0].announce).toBe(false)
  inbox = create()
  await inbox.connect('one', undefined, undefined, true)
  expect((await inbox.read()).rows[0]).toMatchObject({
    aliases: ['two'],
    disabled: 'offline',
    announce: false
  })
  await inbox.connect('two', undefined, undefined, true)
  expect((await inbox.read()).rows).toEqual([])
})

it('persists one retry before dispatch and reconciles the same ID after a lost reply and restart', async () => {
  const failed = row('failed', 'failed')
  const submitted = vi.fn()
  const call: ReceiptTarget['call'] = async (retry, check) => {
    if (!retry) {
      return { token: 'failed', receipts: [failed] }
    }
    expect(check).toBeUndefined()
    submitted(retry)
    expect(JSON.parse(await readFile(file, 'utf8')).machines[0].retry).toEqual(retry)
    throw new Error('timeout')
  }
  await inbox.connect('one', host(call))
  await flush()
  await inbox.retry('machine', 'stale')
  await expect(inbox.retry('machine', 'failed')).rejects.toThrow('timeout')
  await inbox.retry('machine', 'failed')
  expect(submitted).toHaveBeenCalledTimes(1)
  const request = submitted.mock.calls[0][0]
  expect(request).toMatchObject({
    agent: 'claude',
    targetVersion: '2.1.0',
    retryOfRequestId: 'failed'
  })
  expect((await inbox.read()).rows[0].disabled).toBe('pending')
  await inbox.connect('one')
  inbox = create()
  const done = { ...row(request.requestId), retryOfRequestId: 'failed' }
  const reconnected = vi
    .fn()
    .mockResolvedValueOnce(done)
    .mockResolvedValue({ token: 'done', receipts: [{ ...failed, retryUsed: true }, done] })
  await inbox.connect('one', host(reconnected), 'failed')
  await flush()
  expect(reconnected.mock.calls).toEqual([[request, true], []])
  expect((await inbox.read()).rows[0]).toMatchObject({
    requestId: request.requestId,
    outcome: 'succeeded'
  })
  await inbox.retry('machine', 'failed')
  expect(reconnected).toHaveBeenCalledTimes(2)
})

it('holds the cursor on persistence failure and never presents an unsaved result', async () => {
  const t = host(async () => ({ token: 'v', receipts: [row('a')] }))
  await inbox.connect('one', t)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(storage, 'writeSecureFileAsync').mockResolvedValueOnce(false)
  await flush()
  expect((await inbox.read()).rows).toEqual([])
  await inbox.connect('one', t, 'v')
  await flush()
  expect((await inbox.read()).rows[0].requestId).toBe('a')
})

it('admits four reads per second across independent installations', async () => {
  const calls = vi.fn().mockResolvedValue({ token: 'v', receipts: [] })
  for (let i = 0; i < 8; i++) {
    const id = String(i)
    await inbox.connect(id, host(calls, id, id))
  }
  await vi.advanceTimersByTimeAsync(1299)
  expect(calls).toHaveBeenCalledTimes(4)
  await vi.advanceTimersByTimeAsync(1)
  expect(calls).toHaveBeenCalledTimes(8)
  await inbox.read()
})
