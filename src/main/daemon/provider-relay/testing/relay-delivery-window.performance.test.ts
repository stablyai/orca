// Guards #54329: flow-controlled relay delivery releases backlogs in O(N) sent bytes across many
// windows with bounded in-flight bytes, zero rescan, zero polling timers while waiting for credit,
// and linear (non-quadratic) sent bytes across repeated mid-window disconnects and reconnects.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { RELAY_FLOW_INITIAL_CREDIT_BYTES } from '../../protocol/daemon-provider-relay-protocol'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelaySpool } from '../provider-relay-spool'
import { relayRecordCreditBytes } from '../relay-delivery-window'
import { jsonObject } from '../../../../shared/json-stream/json-value-property'

type Frame = { event: string; payload: { seq: number; line: string; attachmentId?: string } }

function parseFrame(raw: string): Frame {
  const obj = jsonObject(JSON.parse(raw))
  const payload = jsonObject(obj?.payload)
  if (
    !obj ||
    typeof obj.event !== 'string' ||
    !payload ||
    typeof payload.seq !== 'number' ||
    typeof payload.line !== 'string'
  ) {
    throw new Error('Unexpected relay frame')
  }
  return {
    event: obj.event,
    payload: {
      seq: payload.seq,
      line: payload.line,
      ...(typeof payload.attachmentId === 'string' ? { attachmentId: payload.attachmentId } : {})
    }
  }
}

function fakeManaged() {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay reads only these members.
  const managed = {
    child: { stdout, stdin, pid: 5151 },
    onExit: () => {},
    stderrTail: () => '',
    close: async () => ({ root: 'exited', tree: null })
  } as unknown as ManagedProviderProcess
  return { managed, stdout }
}

function captureStream() {
  const socket = new PassThrough()
  const frames: Frame[] = []
  let buf = ''
  socket.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    let idx = buf.indexOf('\n')
    while (idx !== -1) {
      const raw = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      if (raw.length > 0) {
        frames.push(parseFrame(raw))
      }
      idx = buf.indexOf('\n')
    }
  })
  return { socket, stream: { socket }, frames }
}

const flushMicrotasks = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function resolveForceGc(): () => void {
  const bunObj = jsonObject(Reflect.get(globalThis, 'Bun'))
  const bunGc = bunObj?.gc
  if (typeof bunGc === 'function') {
    return () => {
      bunGc(true)
    }
  }
  const globalGc: unknown = Reflect.get(globalThis, 'gc')
  if (typeof globalGc === 'function') {
    return () => {
      globalGc()
    }
  }
  setFlagsFromString('--expose-gc')
  const v8Gc: unknown = runInNewContext('gc')
  if (typeof v8Gc === 'function') {
    return () => {
      v8Gc()
    }
  }
  throw new Error('GC trigger unavailable')
}

async function runMultiWindowBacklog(dir: string, recordCount: number) {
  const { managed, stdout } = fakeManaged()
  const relay = new ProviderRelay({
    relayId: `r-backlog-${recordCount}`,
    chatKey: 'chat',
    managed,
    spoolPath: join(dir, `backlog-${recordCount}.ndjson`),
    onSettled: () => {},
    onDetached: () => {}
  })
  try {
    const payload = 'b'.repeat(8 * 1024)
    for (let i = 1; i <= recordCount; i++) {
      stdout.write(`${i}:${payload}\n`)
    }
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(recordCount + 1))

    const cap = captureStream()
    await relay.attach('app', cap.stream, 0, {
      attachmentId: 'att-perf',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })

    let maxInFlightBytes = 0
    let inFlightBytes = 0
    let seen = 0
    let grantId = 1
    let windows = 0
    while (cap.frames.length < recordCount) {
      await flushMicrotasks()
      if (cap.frames.length === seen) {
        await vi.waitFor(() => expect(cap.frames.length).toBeGreaterThan(seen))
      }
      const batch = cap.frames.slice(seen)
      seen = cap.frames.length
      const batchBytes = batch.reduce((sum, f) => sum + relayRecordCreditBytes(f.payload.line), 0)
      inFlightBytes += batchBytes
      if (inFlightBytes > maxInFlightBytes) {
        maxInFlightBytes = inFlightBytes
      }
      if (batchBytes > 0) {
        windows++
        inFlightBytes = Math.max(0, inFlightBytes - batchBytes)
        relay.credit('app', {
          attachmentId: 'att-perf',
          grantId: grantId++,
          creditBytes: batchBytes
        })
      }
    }
    expect(cap.frames.map((f) => f.payload.seq)).toEqual(
      Array.from({ length: recordCount }, (_, i) => i + 1)
    )
    const totalSentBytes = cap.frames.reduce(
      (sum, f) => sum + relayRecordCreditBytes(f.payload.line),
      0
    )
    return { framesSent: cap.frames.length, totalSentBytes, maxInFlightBytes, windows }
  } finally {
    await relay.dispose()
  }
}

async function runRepeatedMidWindowReconnects(dir: string, recordCount: number) {
  const { managed, stdout } = fakeManaged()
  const relay = new ProviderRelay({
    relayId: `r-reconn-${recordCount}`,
    chatKey: 'chat',
    managed,
    spoolPath: join(dir, `reconn-${recordCount}.ndjson`),
    onSettled: () => {},
    onDetached: () => {}
  })
  try {
    const payload = 'r'.repeat(4 * 1024)
    const windowBytes = 32 * 1024
    for (let i = 1; i <= recordCount; i++) {
      stdout.write(`${i}:${payload}\n`)
    }
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(recordCount + 1))

    let durableAck = 0
    let totalSentFrames = 0
    let totalSentBytes = 0
    let reconnects = 0
    while (durableAck < recordCount) {
      reconnects++
      const attachmentId = `att-${reconnects}`
      const cap = captureStream()
      await relay.attach('app', cap.stream, 0, {
        attachmentId,
        initialCreditBytes: windowBytes
      })
      const expectedMin = Math.min(recordCount - durableAck, 4)
      await vi.waitFor(() => expect(cap.frames.length).toBeGreaterThanOrEqual(expectedMin), {
        interval: 2
      })
      await flushMicrotasks()
      await flushMicrotasks()

      const batch = cap.frames
      expect(batch[0]?.payload.seq).toBe(durableAck + 1)
      totalSentFrames += batch.length
      totalSentBytes += batch.reduce((sum, f) => sum + relayRecordCreditBytes(f.payload.line), 0)

      // Durably ack half of the delivered window (or all if at the end), then drop mid-window.
      const advance =
        durableAck + batch.length >= recordCount
          ? batch.length
          : Math.max(1, Math.floor(batch.length / 2))
      durableAck += advance
      relay.ack(durableAck, undefined, { attachmentId })
      cap.socket.destroy()
      await vi.waitFor(() => expect(relay.attachedClientId).toBeNull(), { interval: 2 })
    }
    return { totalSentFrames, totalSentBytes, reconnects }
  } finally {
    await relay.dispose()
  }
}

describe('relay delivery window performance contracts', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-flow-perf-'))
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  it('releases N and 10N backlogs through many windows in linear sent frames with bounded in-flight bytes and zero polling timers', async () => {
    const small = await runMultiWindowBacklog(dir, 40)
    const large = await runMultiWindowBacklog(dir, 400)

    expect(small.framesSent).toBe(40)
    expect(large.framesSent).toBe(400)
    expect(small.maxInFlightBytes).toBeLessThanOrEqual(RELAY_FLOW_INITIAL_CREDIT_BYTES)
    expect(large.maxInFlightBytes).toBeLessThanOrEqual(RELAY_FLOW_INITIAL_CREDIT_BYTES)
    expect(large.windows).toBeGreaterThan(small.windows)
    // Exact 1:1 delivery with zero rescan duplication at 10N.
    expect(large.framesSent / small.framesSent).toBe(10)

    // Verify waiting for credit registers zero polling timers even past the spool pause watermark.
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-no-timers',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'no-timers.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    try {
      const chunk = 't'.repeat(128 * 1024)
      for (let i = 0; i < 10; i++) {
        stdout.write(`${chunk}\n`)
      }
      await vi.waitFor(() => expect(relay.info().nextSeq).toBe(11))
      const cap = captureStream()
      await relay.attach('app', cap.stream, 0, {
        attachmentId: 'att-zero',
        initialCreditBytes: 0
      })
      await flushMicrotasks()
      vi.advanceTimersByTime(10 * 60_000)
      expect(cap.frames.length).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      await relay.dispose()
    }
  })

  it('scales sent bytes linearly (not quadratically) across repeated mid-window disconnects at N and 10N', async () => {
    const small = await runRepeatedMidWindowReconnects(dir, 20)
    const large = await runRepeatedMidWindowReconnects(dir, 200)

    // Linear growth (~10x) rather than quadratic suffix retransmission (~100x).
    expect(large.totalSentBytes / small.totalSentBytes).toBeLessThan(15)
    expect(large.totalSentFrames / small.totalSentFrames).toBeLessThan(15)
    // Each record is sent at most ~2.5x even when disconnecting after acking only half of every window.
    expect(large.totalSentFrames).toBeLessThanOrEqual(500)
  })

  it('keeps legacy spool replay sent[] bookkeeping collectible after completion at N and 10N while attached', async () => {
    const forceGc = resolveForceGc()

    const runLegacyAttachAndTrackSent = async (
      spool: ProviderRelaySpool,
      recordCount: number
    ): Promise<{ last: number; sentRef: WeakRef<unknown[]> }> => {
      const sentRefs: WeakRef<unknown[]>[] = []
      const originalFilter = Array.prototype.filter
      Array.prototype.filter = function capturedFilter(...args: Parameters<typeof originalFilter>) {
        if (sentRefs.length === 0 && Array.isArray(this) && this.length === recordCount) {
          sentRefs.push(new WeakRef(this))
        }
        return originalFilter.apply(this, args)
      }
      try {
        const last = await spool.attach(0)
        expect(sentRefs.length).toBe(1)
        return { last, sentRef: sentRefs[0] }
      } finally {
        Array.prototype.filter = originalFilter
        // Clear any polymorphic IC cache slot on Array.prototype.filter before GC.
        ;[0].filter(() => true)
      }
    }

    const gcOnCleanStack = (): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(() => {
          forceGc()
          resolve()
        }, 0)
      })

    const verifyLegacyCollection = async (recordCount: number): Promise<void> => {
      const owners = 5
      const spools: ProviderRelaySpool[] = []
      const refs: WeakRef<unknown[]>[] = []
      try {
        for (let owner = 0; owner < owners; owner++) {
          let delivered = 0
          const spool = new ProviderRelaySpool({
            path: join(dir, `legacy-gc-${recordCount}-${owner}.ndjson`),
            deliver: () => {
              delivered++
            },
            onPressureChanged: () => {}
          })
          spools.push(spool)
          for (let seq = 1; seq <= recordCount; seq++) {
            spool.append(`row-${seq}`)
          }
          const { last, sentRef } = await runLegacyAttachAndTrackSent(spool, recordCount)
          expect(last).toBe(recordCount)
          expect(delivered).toBe(recordCount)
          spool.ack(recordCount)
          refs.push(sentRef)
        }
        // Run GC from top-level timer ticks while all 5 legacy attachments stay live.
        // A cancelWait -> sent[] leak retains 0/5; non-retaining replay collects them before detach.
        let collected = 0
        for (let i = 0; i < 12; i++) {
          await gcOnCleanStack()
          collected = refs.filter((ref) => ref.deref() === undefined).length
          if (collected === owners) {
            break
          }
        }
        expect(collected).toBeGreaterThanOrEqual(owners - 1)
      } finally {
        await Promise.all(spools.map((spool) => spool.dispose()))
      }
    }

    await verifyLegacyCollection(1_000)
    await verifyLegacyCollection(10_000)
  })
})
