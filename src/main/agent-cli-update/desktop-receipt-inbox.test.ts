import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as storage from './desktop-receipt-storage'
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
