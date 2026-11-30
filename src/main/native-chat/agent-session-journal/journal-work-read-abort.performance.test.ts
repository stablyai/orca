// #52888: timed-out interrupt reads must leave the reader admission queue.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { JournalSqlReaderPool } from './journal-sql-reader-pool'
import { journalSqlReads } from './journal-sql-reads'
import type { JournalSqlWorkRead } from './journal-work-read'
import { createQueuedMessageTestRig } from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

it.each([100, 1_000])('withdraws %i expired work reads without posting them', async (count) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-work-read-abort-'))
  const workerPath = join(dir, 'reader.cjs')
  const releaseFile = join(dir, 'release')
  await writeFile(
    workerPath,
    `const { parentPort, workerData } = require('node:worker_threads')
const { watch, existsSync } = require('node:fs')
const { dirname, join } = require('node:path')
const release = join(dirname(workerData.filename), 'release')
const blocked = []
const answer = (id) =>
  parentPort.postMessage({ type: 'point', id, result: { kind: 'work', answer: { id } } })
const watcher = watch(dirname(release), () => {
  if (existsSync(release)) for (const id of blocked.splice(0)) answer(id)
})

watcher.unref()
parentPort.on('message', ({ id }) => {
  if (existsSync(release)) answer(id)
  else blocked.push(id)
})
parentPort.postMessage({ type: 'ready' })`
  )
  const pool = new JournalSqlReaderPool(join(dir, 'domain.db'), join(dir, 'legacy.db'), workerPath)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protocol fixture never reads the authority and only uses the request's operation tag.
  const work = { operation: { kind: 'state' } } as JournalSqlWorkRead
  const reads = journalSqlReads(pool, 'worker')
  const signals = Array.from({ length: count }, () => new AbortController())
  try {
    const pending = signals.map(({ signal }) =>
      reads.work(work, signal).then(
        () => 'read',
        () => 'aborted'
      )
    )
    await expect.poll(() => pool.retention().waiting).toBe(count - 8)
    const control = journalSqlReads(pool, 'control')
    const probe = control.work(work)
    void probe.catch(() => undefined)
    for (const signal of signals) {
      signal.abort()
    }
    await expect.poll(() => pool.retention().waiting).toBe(1)
    expect(pool.retention().inFlight).toBe(8)
    await writeFile(releaseFile, '')
    await expect(probe).resolves.toEqual({ id: expect.any(Number) })
    const outcomes = await Promise.all(pending)
    expect(outcomes.filter((outcome) => outcome === 'read')).toHaveLength(8)
    expect(outcomes.filter((outcome) => outcome === 'aborted')).toHaveLength(count - 8)
  } finally {
    await pool.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it.each([100, 1_000])('admits one interrupt snapshot with %i prior output rows', async (count) => {
  const rig = await createQueuedMessageTestRig()
  try {
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    const fence = rig.store.requireWritableRecord(HOST_TEST_SESSION).lease.runtimeFence
    await journal.appendLifecycleBatch({
      settlementId: 'seed-stream',
      fence,
      mutations: Array.from({ length: count }, (_, index) => ({
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: `line-${index}` },
        turnScope: { kind: 'thread' },
        body: { kind: 'status', text: 'Streaming output' }
      }))
    })
    const original = journal.reads.work.bind(journal.reads)
    const read = vi.spyOn(journal.reads, 'work')
    let attempts = 0
    read.mockImplementation(async (input, signal) => {
      const answer = await original(input, signal)
      if (input.operation.kind !== 'turn' || !signal) {
        return answer
      }
      attempts++
      return attempts === 1
        ? { ...answer, physicalCursor: { ...answer.physicalCursor, sequence: 0 } }
        : answer
    })
    const signal = new AbortController().signal
    try {
      await expect(rig.host.reads.workerInterruptTurn(HOST_TEST_SESSION, signal)).rejects.toThrow(
        'The worker changed'
      )
      expect(attempts).toBe(1)
      await expect(rig.host.reads.workerInterruptTurn(HOST_TEST_SESSION, signal)).resolves.toEqual({
        turnId: null
      })
      expect(attempts).toBe(2)
    } finally {
      read.mockRestore()
    }
  } finally {
    await rig.dispose()
  }
})
