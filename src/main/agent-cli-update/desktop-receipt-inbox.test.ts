import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as storage from './desktop-receipt-storage'
import { notSent, DesktopReceiptInbox, type ReceiptTarget } from './desktop-receipt-inbox'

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
  expect(windows.map((s) => s.announcements.length)).toEqual([1, 0])
  await inbox.connect(t.env, t, 'terminal')
  await vi.advanceTimersByTimeAsync(2000)
  expect(call).toHaveBeenCalledTimes(2)
  inbox = create()
  await inbox.connect(t.env, t, 'terminal')
  expect(await inbox.read()).toMatchObject({ rows: [{ requestId: 'a' }], announcements: [] })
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
  expect((await inbox.read()).announcements).toEqual([])
  inbox = create()
  await inbox.connect('one', undefined, undefined, true)
  expect((await inbox.read()).rows[0]).toMatchObject({
    aliases: ['two'],
    disabled: 'offline'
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
  vi.spyOn(storage, 'writeInbox').mockRejectedValueOnce(new Error('disk'))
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

it('retains a terminal notice when a pending update replaces its pill before any reader attaches', async () => {
  const snapshot = { token: 'a', receipts: [row('a', 'failed')] }
  const t = host(async () => snapshot)
  await inbox.connect('one', t)
  await flush()
  snapshot.receipts.push(row('b', 'pending'))
  snapshot.token = 'b'
  inbox.invalidate('one')
  await flush()
  await vi.advanceTimersByTimeAsync(750)
  expect(await inbox.read()).toMatchObject({
    rows: [{ requestId: 'b' }],
    announcements: [{ requestId: 'a', outcome: 'failed', disabled: 'stale' }]
  })
  expect((await inbox.read()).announcements).toEqual([])
})

it('repairs an alias whose initial registration failed before removing the first pairing', async () => {
  const call = vi.fn().mockResolvedValue({ token: 'a', receipts: [row('a')] })
  await inbox.connect('one', host(call))
  await flush()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(storage, 'writeInbox').mockRejectedValueOnce(new Error('disk'))
  const alias = host(call, 'two')
  await expect(inbox.connect('two', alias, 'a')).rejects.toThrow('disk')
  await inbox.connect('two', alias, 'a')
  await inbox.connect('one', undefined, undefined, true)
  await vi.advanceTimersByTimeAsync(750)
  expect(await inbox.read()).toMatchObject({
    announcements: [{ requestId: 'a', aliases: ['two'] }]
  })
  expect(call).toHaveBeenCalledTimes(1)
})

it('clears a retry rejected before dispatch even across a restart', async () => {
  const call = vi.fn().mockResolvedValue({ token: 'a', receipts: [row('a', 'failed')] })
  await inbox.connect('one', host(call))
  await flush()
  call.mockRejectedValueOnce(notSent)
  await expect(inbox.retry('machine', 'a')).rejects.toBe(notSent)
  expect((await inbox.read()).rows[0].disabled).toBeNull()
  inbox = create()
  await inbox.connect('one', host(call), 'a')
  expect((await inbox.read()).rows[0].disabled).toBeNull()
})

it('keeps a retry available when the host defers it behind another update', async () => {
  const failed = row('failed', 'failed')
  const requests: NonNullable<Parameters<ReceiptTarget['call']>[0]>[] = []
  const call: ReceiptTarget['call'] = async (retry, check) => {
    if (!retry) {
      const deferred = requests.at(-1)
      return {
        token: deferred ? 'deferred' : 'failed',
        receipts: deferred
          ? [failed, { ...row(deferred.requestId, 'deferred'), retryOfRequestId: 'failed' }]
          : [failed]
      }
    }
    if (check) {
      return requests.includes(retry) ? row(retry.requestId, 'deferred') : null
    }
    requests.push(retry)
    return row(retry.requestId, 'deferred')
  }
  await inbox.connect('one', host(call))
  await flush()
  await inbox.retry('machine', 'failed')
  await flush()
  expect((await inbox.read()).rows[0].disabled).toBeNull()
  await vi.advanceTimersByTimeAsync(1000)
  await inbox.retry('machine', 'failed')
  expect(requests).toHaveLength(2)
})

it('reuses the original persisted retry when the reconnected host has no record', async () => {
  const failed = row('a', 'failed')
  const call = vi
    .fn()
    .mockResolvedValueOnce({ token: 'a', receipts: [failed] })
    .mockRejectedValueOnce(new Error('lost'))
  await inbox.connect('one', host(call))
  await flush()
  await expect(inbox.retry('machine', 'a')).rejects.toThrow('lost')
  const request = call.mock.calls[1][0]
  await inbox.connect('one')
  const done = row(request.requestId)
  inbox = create()
  const restored = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(done)
    .mockResolvedValueOnce({ token: 'b', receipts: [failed, done] })
  await inbox.connect('one', host(restored), 'a')
  await flush()
  expect(restored.mock.calls).toEqual([[request, true], [request], []])
  expect((await inbox.read()).rows[0].requestId).toBe(request.requestId)
})

it.each(['mute', 'unpair'])('drops an unclaimed batch on %s', async (action) => {
  await inbox.connect(
    'one',
    host(async () => ({ token: 'a', receipts: [row('a')] }))
  )
  await flush()
  if (action === 'mute') {
    await inbox.mute(true)
    await inbox.mute(false)
  } else {
    await inbox.connect('one', undefined, undefined, true)
    await inbox.connect(
      'one',
      host(async () => ({ token: 'b', receipts: [row('b', 'pending')] }))
    )
    await flush()
  }
  await vi.advanceTimersByTimeAsync(750)
  expect((await inbox.read()).announcements).toEqual([])
})

it('keeps only the latest 128 undelivered machine notices', async () => {
  vi.spyOn(storage, 'writeInbox').mockResolvedValue(undefined)
  const call = vi.fn().mockResolvedValue({ token: 'a', receipts: [row('a')] })
  for (let i = 0; i < 129; i++) {
    const id = String(i)
    await inbox.connect(id, host(call, id, id))
  }
  await vi.advanceTimersByTimeAsync(34000)
  const { rows, announcements } = await inbox.read()
  expect(rows).toHaveLength(129)
  expect(announcements).toHaveLength(128)
  expect(announcements.map((r) => r.id)).not.toContain('0')
})

it('writes once per new empty-history installation and notifies only for visible rows', async () => {
  const changed = vi.fn()
  const write = vi.spyOn(storage, 'writeInbox')
  const call = vi.fn().mockResolvedValue({ token: 'empty', receipts: [] })
  const connectAll = async () => {
    inbox = new DesktopReceiptInbox(file, changed, () => true)
    for (const id of ['a', 'b', 'c']) {
      await inbox.connect(id, host(call, id, id), 'empty')
    }
    await vi.advanceTimersByTimeAsync(1300)
    await inbox.read()
  }
  await connectAll()
  expect(call).toHaveBeenCalledTimes(3)
  expect(write).toHaveBeenCalledTimes(3)
  const saved = JSON.parse(await readFile(file, 'utf8')).machines
  expect(saved.map((m: { aliases: string[] }) => m.aliases)).toEqual([['a'], ['b'], ['c']])
  await connectAll()
  expect(call).toHaveBeenCalledTimes(3)
  expect(write).toHaveBeenCalledTimes(3)
  await inbox.connect('a', undefined, undefined, true)
  expect(write).toHaveBeenCalledTimes(4)
  expect(changed).not.toHaveBeenCalled()
  call.mockResolvedValue({ token: 'row', receipts: [row('r')] })
  inbox.invalidate('b')
  await vi.advanceTimersByTimeAsync(300)
  await inbox.read()
  expect(changed).toHaveBeenCalledTimes(1)
})
