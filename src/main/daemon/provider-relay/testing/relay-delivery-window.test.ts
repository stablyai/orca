import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import {
  PROVIDER_RELAY_FLOW_CONTROL_PROTOCOL_VERSION,
  RELAY_FLOW_INITIAL_CREDIT_BYTES,
  RELAY_FLOW_MAX_IN_FLIGHT_BYTES,
  type ProviderRelayAttachResult,
  type ProviderRelayCreditResult
} from '../../protocol/daemon-provider-relay-protocol'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import {
  BINARY_STREAM_FRAMING,
  createBinaryStreamFrameReader,
  type DaemonStreamFraming
} from '../../transport/framing/daemon-stream-binary-framing'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelaySpool } from '../provider-relay-spool'
import { SpoolFile } from '../provider-relay-spool-file'
import { SpoolReaderSlot } from '../provider-relay-spool-reader-slot'
import { waitAndReplaySpoolFile } from '../provider-relay-spool-replay'
import { RelayDeliveryWindow, relayRecordCreditBytes } from '../relay-delivery-window'
import { jsonObject, jsonProperty } from '../../../../shared/json-stream/json-value-property'

type DecodedRelayEvent = {
  type?: string
  event: string
  sessionId: string
  payload: Record<string, unknown>
}

function toDecodedRelayEvent(value: unknown): DecodedRelayEvent {
  const obj = jsonObject(value)
  const payload = jsonObject(obj?.payload)
  if (!obj || typeof obj.event !== 'string' || typeof obj.sessionId !== 'string' || !payload) {
    throw new Error('Unexpected relay event frame')
  }
  return {
    ...(typeof obj.type === 'string' ? { type: obj.type } : {}),
    event: obj.event,
    sessionId: obj.sessionId,
    payload
  }
}

function fakeManaged(): {
  managed: ManagedProviderProcess
  stdout: PassThrough
  stdin: PassThrough
  exit: (code?: number | null) => void
  closed: () => number
} {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  let onExit: (exit: { code: number | null; signal: null; processless: boolean }) => void = () => {}
  let closeCalls = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay reads only these managed process members.
  const managed = {
    child: { stdout, stdin, pid: 4242 },
    onExit: (listener: typeof onExit) => {
      onExit = listener
    },
    stderrTail: () => 'stderr-tail',
    close: async () => {
      closeCalls++
      return { root: 'exited', tree: null }
    }
  } as unknown as ManagedProviderProcess
  return {
    managed,
    stdout,
    stdin,
    exit: (code = 0) => onExit({ code, signal: null, processless: false }),
    closed: () => closeCalls
  }
}

function createNdjsonCapture() {
  const socket = new PassThrough()
  const events: DecodedRelayEvent[] = []
  let buffer = ''
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let idx = buffer.indexOf('\n')
    while (idx !== -1) {
      const raw = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      if (raw.length > 0) {
        events.push(toDecodedRelayEvent(JSON.parse(raw)))
      }
      idx = buffer.indexOf('\n')
    }
  })
  return { socket, stream: { socket }, events }
}

function createBinaryCapture() {
  const socket = new PassThrough()
  const events: DecodedRelayEvent[] = []
  const reader = createBinaryStreamFrameReader(
    (event) => {
      events.push(toDecodedRelayEvent(event))
    },
    (error) => {
      throw error
    }
  )
  socket.on('data', (chunk: Buffer) => reader.feed(chunk))
  const framing: DaemonStreamFraming = BINARY_STREAM_FRAMING
  return { socket, stream: { socket, framing }, events }
}

function reassembledLines(events: readonly DecodedRelayEvent[], eventName = 'relayData') {
  const assembled: { seq: number; line: string; attachmentId: unknown }[] = []
  let partial: { seq: number; pieces: string[]; attachmentId: unknown } | null = null
  for (const frame of events) {
    if (frame.event !== eventName) {
      continue
    }
    const seq = Number(frame.payload.seq)
    const line = String(frame.payload.line ?? '')
    const more = frame.payload.more === true
    const attachmentId = frame.payload.attachmentId
    if (more) {
      if (partial && partial.seq === seq && partial.attachmentId === attachmentId) {
        partial.pieces.push(line)
      } else {
        partial = { seq, pieces: [line], attachmentId }
      }
      continue
    }
    if (partial && partial.seq === seq && partial.attachmentId === attachmentId) {
      assembled.push({ seq, line: partial.pieces.join('') + line, attachmentId })
      partial = null
    } else {
      partial = null
      assembled.push({ seq, line, attachmentId })
    }
  }
  return assembled
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('relay delivery window and flow-controlled daemon protocol', () => {
  let dir: string
  const cleanups: (() => Promise<void> | void)[] = []

  function createRelay(id: string) {
    const run = fakeManaged()
    const spoolPath = join(dir, `${id}.ndjson`)
    const relay = new ProviderRelay({
      relayId: id,
      chatKey: `chat-${id}`,
      managed: run.managed,
      spoolPath,
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())
    return { ...run, relay, spoolPath }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-flow-'))
  })

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('bounds in-flight credit, ignores duplicate grantIds, and caps at 512 KiB absolute allowance', () => {
    const win = new RelayDeliveryWindow('att-1')
    expect(win.availableBytes).toBe(RELAY_FLOW_INITIAL_CREDIT_BYTES)

    // Trying to inflate past 512 KiB caps cleanly at 512 KiB.
    expect(win.grant(1, 1024 * 1024)).toEqual({
      applied: true,
      availableBytes: RELAY_FLOW_MAX_IN_FLIGHT_BYTES,
      lastGrantId: 1
    })
    // Duplicate and older grantIds are idempotent no-ops.
    expect(win.consume(128 * 1024)).toBe(true)
    expect(win.grant(1, 256 * 1024)).toEqual({
      applied: false,
      availableBytes: 384 * 1024,
      lastGrantId: 1
    })
    expect(win.consume(384 * 1024)).toBe(true)
    expect(win.availableBytes).toBe(0)
    expect(win.inFlightBytes).toBe(RELAY_FLOW_MAX_IN_FLIGHT_BYTES)
    expect(win.canAdmit(1)).toBe(false)

    // Returning credit lowers inFlight and reopens available credit.
    expect(win.grant(2, 256 * 1024)).toEqual({
      applied: true,
      availableBytes: 256 * 1024,
      lastGrantId: 2
    })
    expect(win.inFlightBytes).toBe(256 * 1024)
  })

  it('releases a multi-window backlog in order with bounded in-flight bytes and tags every frame with attachmentId', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-backlog',
      chatKey: 'chat-1',
      managed,
      spoolPath: join(dir, 'r-backlog.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    // Populate initialize + pending preamble plus >750 KiB of detached spool backlog (~3 windows).
    relay.write('{"id":1,"method":"initialize","params":{}}\n')
    stdout.write('{"id":1,"result":{"protocolVersion":1}}\n')
    stdout.write(
      '{"id":2,"method":"item/commandExecution/requestApproval","params":{"itemId":"i1"}}\n'
    )
    const body = 'x'.repeat(16 * 1024)
    const totalDataLines = 50
    for (let i = 0; i < totalDataLines; i++) {
      stdout.write(`{"n":${i},"body":"${body}"}\n`)
    }
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(2 + totalDataLines + 1))

    const capture = createBinaryCapture()
    const attached = await relay.attach('app-1', capture.stream, 0, {
      attachmentId: 'att-1',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    expect(attached.initializeResultSent).toBe(true)
    expect(attached.pending).toEqual([2])
    expect(attached.replayThroughSeq).toBe(2 + totalDataLines)

    // Wait for first window to stall; verify in-flight credited bytes stay <= 256 KiB.
    await vi.waitFor(() => expect(reassembledLines(capture.events).length).toBeGreaterThan(0))
    await tick()
    await tick()
    const firstWindowCount = reassembledLines(capture.events).length
    expect(firstWindowCount).toBeLessThan(2 + totalDataLines)
    let firstWindowCost = 0
    for (const frame of capture.events) {
      expect(frame.payload.attachmentId).toBe('att-1')
      firstWindowCost += relayRecordCreditBytes(String(frame.payload.line ?? ''))
    }
    expect(firstWindowCost).toBeLessThanOrEqual(RELAY_FLOW_INITIAL_CREDIT_BYTES)

    // Credit does NOT advance durable ack.
    expect(relay.info().ackedSeq).toBe(0)

    // Duplicate grantId cannot enlarge window; monotonically increasing grants drain all windows.
    let grantId = 1
    let processedEvents = 0
    while (reassembledLines(capture.events).length < 2 + totalDataLines) {
      const batch = capture.events.slice(processedEvents)
      processedEvents = capture.events.length
      const bytes = batch.reduce(
        (sum, frame) => sum + relayRecordCreditBytes(String(frame.payload.line ?? '')),
        0
      )
      if (bytes > 0) {
        const res = relay.credit('app-1', { attachmentId: 'att-1', grantId, creditBytes: bytes })
        expect(res.applied).toBe(true)
        // Re-sending same grantId is a no-op.
        const dup = relay.credit('app-1', { attachmentId: 'att-1', grantId, creditBytes: bytes })
        expect(dup.applied).toBe(false)
        grantId++
      }
      await tick()
    }

    const delivered = reassembledLines(capture.events)
    expect(delivered.map((r) => r.seq)).toEqual(
      Array.from({ length: 2 + totalDataLines }, (_, i) => i + 1)
    )
    expect(delivered.every((r) => r.attachmentId === 'att-1')).toBe(true)
    expect(capture.events.some((e) => e.event === 'relayInitialize')).toBe(true)
    expect(capture.events.some((e) => e.event === 'relayPending')).toBe(true)

    // Durable ack still 0 until relayAck with active attachmentId.
    expect(relay.info().ackedSeq).toBe(0)
    relay.ack(2 + totalDataLines, undefined, { attachmentId: 'att-1' })
    expect(relay.info().ackedSeq).toBe(2 + totalDataLines)
  })

  it('disconnects mid-window and replays from durable ack across repeated reconnects', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-reconnect',
      chatKey: 'chat-2',
      managed,
      spoolPath: join(dir, 'r-reconnect.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    const lineBody = 'a'.repeat(16 * 1024)
    const count = 40
    for (let i = 1; i <= count; i++) {
      stdout.write(`${i}:${lineBody}\n`)
    }
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(count + 1))

    // Attach 1: receive first window (~15 lines), durably ack only first 6, then drop socket mid-window.
    const cap1 = createNdjsonCapture()
    await relay.attach('app-1', cap1.stream, 0, {
      attachmentId: 'att-1',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(cap1.events).length).toBeGreaterThanOrEqual(10))
    await tick()
    const delivered1 = reassembledLines(cap1.events)
    expect(delivered1.length).toBeLessThan(count)

    relay.ack(6, undefined, { attachmentId: 'att-1' })
    expect(relay.info().ackedSeq).toBe(6)

    // Socket close invalidates att-1 immediately.
    cap1.socket.destroy()
    await vi.waitFor(() => expect(relay.attachedClientId).toBeNull())

    // Stale credit/ack for att-1 are ignored.
    expect(
      relay.credit('app-1', { attachmentId: 'att-1', grantId: 1, creditBytes: 256 * 1024 }).applied
    ).toBe(false)
    relay.ack(20, undefined, { attachmentId: 'att-1' })
    expect(relay.info().ackedSeq).toBe(6)

    // Attach 2: starts at durable ack (6 -> first delivered seq is 7), never at provisional cursor!
    const cap2 = createNdjsonCapture()
    await relay.attach('app-2', cap2.stream, 0, {
      attachmentId: 'att-2',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(cap2.events).length).toBeGreaterThanOrEqual(10))
    await tick()
    const delivered2 = reassembledLines(cap2.events)
    expect(delivered2[0]?.seq).toBe(7)
    expect(delivered2.every((r) => r.attachmentId === 'att-2')).toBe(true)

    // Ack through 15, then supersede with Attach 3 (second attach takeover).
    relay.ack(15, undefined, { attachmentId: 'att-2' })
    const cap3 = createNdjsonCapture()
    await relay.attach('app-3', cap3.stream, 0, {
      attachmentId: 'att-3',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    // Stale att-2 grant & ack cannot touch att-3 or ackedSeq.
    expect(
      relay.credit('app-2', { attachmentId: 'att-2', grantId: 1, creditBytes: 256 * 1024 }).applied
    ).toBe(false)
    relay.ack(30, undefined, { attachmentId: 'att-2' })
    expect(relay.info().ackedSeq).toBe(15)

    // Drain rest on att-3.
    let grantId = 1
    let seen = 0
    while (reassembledLines(cap3.events).length < count - 15) {
      const batch = cap3.events.slice(seen)
      seen = cap3.events.length
      const bytes = batch.reduce(
        (sum, frame) => sum + relayRecordCreditBytes(String(frame.payload.line ?? '')),
        0
      )
      if (bytes > 0) {
        relay.credit('app-3', { attachmentId: 'att-3', grantId: grantId++, creditBytes: bytes })
      }
      await tick()
    }
    const delivered3 = reassembledLines(cap3.events)
    expect(delivered3.map((r) => r.seq)).toEqual(
      Array.from({ length: count - 15 }, (_, i) => i + 16)
    )
  })

  it('invalidates on close/kill and agent-exit while awaiting credit without sending clean exit before retained output', async () => {
    const { managed, stdout, exit, closed } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-exit',
      chatKey: 'chat-3',
      managed,
      spoolPath: join(dir, 'r-exit.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    const payload = 'z'.repeat(32 * 1024)
    const count = 20
    for (let i = 1; i <= count; i++) {
      stdout.write(`${i}:${payload}\n`)
    }
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(count + 1))

    // Attach 1 pauses at 256 KiB; close('brief') invalidates lease without advancing ackedSeq.
    const cap1 = createNdjsonCapture()
    await relay.attach('app-1', cap1.stream, 0, {
      attachmentId: 'att-1',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(cap1.events).length).toBeGreaterThan(0))
    await relay.close('brief')
    expect(closed()).toBe(1)
    expect(relay.attachedClientId).toBeNull()
    expect(relay.info().ackedSeq).toBe(0)
    expect(
      relay.credit('app-1', { attachmentId: 'att-1', grantId: 1, creditBytes: 256 * 1024 }).applied
    ).toBe(false)

    // Now attach 2 pauses mid-replay, and agent exits + ends stdout while paused!
    const cap2 = createNdjsonCapture()
    await relay.attach('app-2', cap2.stream, 0, {
      attachmentId: 'att-2',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(cap2.events).length).toBeGreaterThan(0))
    stdout.end()
    exit(0)
    await tick()
    await tick()

    // Exit MUST NOT precede the retained output while paused awaiting credit.
    expect(cap2.events.some((e) => e.event === 'relayExit')).toBe(false)
    expect(relay.finished).toBe(false)

    // Disconnect att-2 while paused; exit still undelivered and relay still retained.
    await relay.detach('app-2')
    expect(relay.finished).toBe(false)

    // Attach 3 drains every retained record, and ONLY AFTER the final record receives relayExit.
    const cap3 = createNdjsonCapture()
    await relay.attach('app-3', cap3.stream, 0, {
      attachmentId: 'att-3',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    let grantId = 1
    let seen = 0
    while (!cap3.events.some((e) => e.event === 'relayExit')) {
      const batch = cap3.events.slice(seen)
      seen = cap3.events.length
      const bytes = batch
        .filter((f) => f.event === 'relayData')
        .reduce((sum, f) => sum + relayRecordCreditBytes(String(f.payload.line ?? '')), 0)
      if (bytes > 0) {
        relay.credit('app-3', { attachmentId: 'att-3', grantId: grantId++, creditBytes: bytes })
      }
      await tick()
    }
    const exitIndex = cap3.events.findIndex((e) => e.event === 'relayExit')
    const dataEvents = cap3.events.filter((e) => e.event === 'relayData')
    expect(dataEvents.length).toBe(count)
    expect(exitIndex).toBe(cap3.events.length - 1)
    expect(cap3.events[exitIndex]?.payload.attachmentId).toBe('att-3')
    expect(cap3.events[exitIndex]?.payload.code).toBe(0)

    // Still not finished until durable ack reaches the final record.
    expect(relay.finished).toBe(false)
    relay.ack(count, undefined, { attachmentId: 'att-3' })
    expect(relay.finished).toBe(true)
  })

  it('delivers oversize >2 MiB records with multibyte UTF-8 and surrogate pairs without deadlocking', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-oversize',
      chatKey: 'chat-4',
      managed,
      spoolPath: join(dir, 'r-oversize.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    const small = 's'.repeat(64 * 1024)
    // >2 MiB UTF-8 line with emoji surrogate pairs spanning the 1 MiB piece boundary.
    const giant1 = 'é😀漢'.repeat(350_000)
    const giant2 = '🚀'.repeat(600_000)
    const tail = 'final-line'
    expect(Buffer.byteLength(giant1, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)
    expect(Buffer.byteLength(giant2, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)

    stdout.write(`${small}\n${giant1}\n${giant2}\n${tail}\n`)
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(5))

    const cap = createBinaryCapture()
    await relay.attach('app-1', cap.stream, 0, {
      attachmentId: 'att-big',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })

    // Small record arrives, giant1 waits while small is in flight.
    await vi.waitFor(() => expect(reassembledLines(cap.events).length).toBe(1))
    await tick()
    await tick()
    expect(reassembledLines(cap.events).length).toBe(1)

    // Returning credit for small brings inFlight to 0 -> giant1 is admitted once!
    relay.credit('app-1', {
      attachmentId: 'att-big',
      grantId: 1,
      creditBytes: relayRecordCreditBytes(small)
    })
    await vi.waitFor(() => expect(reassembledLines(cap.events).length).toBe(2))
    await tick()
    await tick()
    // giant2 MUST wait while giant1 is in flight.
    expect(reassembledLines(cap.events).length).toBe(2)

    // Returning a bounded window credit unblocks giant2 without deadlock.
    relay.credit('app-1', {
      attachmentId: 'att-big',
      grantId: 2,
      creditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(cap.events).length).toBe(3))
    await tick()
    expect(reassembledLines(cap.events).length).toBe(3)

    // Returning credit unblocks tail.
    relay.credit('app-1', {
      attachmentId: 'att-big',
      grantId: 3,
      creditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(cap.events).length).toBe(4))

    const lines = reassembledLines(cap.events)
    expect(lines.map((r) => r.seq)).toEqual([1, 2, 3, 4])
    expect(lines[0]?.line).toBe(small)
    expect(lines[1]?.line).toBe(giant1)
    expect(lines[2]?.line).toBe(giant2)
    expect(lines[3]?.line).toBe(tail)
    expect(cap.events.every((e) => e.payload.attachmentId === 'att-big')).toBe(true)
  })

  it('holds child stdout paused at spool watermarks until durable acks drain, and surfaces spool read failure explicitly', async () => {
    const pressure: boolean[] = []
    const path = join(dir, 'watermarks.ndjson')
    const spool = new ProviderRelaySpool({
      path,
      deliver: () => {},
      onPressureChanged: (paused) => pressure.push(paused),
      memoryCapBytes: 1024,
      fileCapBytes: 2048
    })
    cleanups.push(() => spool.dispose())

    // Fill detached spool past fileCap (2048).
    for (let i = 0; i < 12; i++) {
      spool.append('x'.repeat(250))
    }
    expect(pressure).toEqual([true])

    // Flow attach keeps file pause active until durable acks drop below half fileCap!
    spool.beginFlowAttach()
    expect(pressure).toEqual([true])
    spool.ack(3)
    expect(pressure).toEqual([true])
    spool.ack(12)
    expect(pressure).toEqual([true, false])

    // While attached in flow mode, memory fills past memoryCap (1024) without cutting, pauses,
    // and resumes only after durable acks drop memory below half.
    for (let i = 0; i < 6; i++) {
      spool.append('y'.repeat(250))
    }
    expect(pressure).toEqual([true, false, true])
    spool.ack(18)
    expect(pressure).toEqual([true, false, true, false])

    // Ordinary keepFrom cut also unblocks fileCap pause when flow-attached after a detached file backlog.
    const cutPressure: boolean[] = []
    const cutSpool = new ProviderRelaySpool({
      path: join(dir, 'file-cut.ndjson'),
      deliver: () => {},
      onPressureChanged: (paused) => cutPressure.push(paused),
      memoryCapBytes: 1024,
      fileCapBytes: 2048
    })
    cleanups.push(() => cutSpool.dispose())
    for (let i = 0; i < 12; i++) {
      cutSpool.append('f'.repeat(250))
    }
    expect(cutPressure).toEqual([true])
    const gen = cutSpool.beginFlowAttach()
    let cutActive = true
    await cutSpool.runFlowDelivery(gen, 0, {
      isCurrent: () => cutActive,
      deliverFile: async () => true,
      costFor: () => 1,
      waitForCredit: async () => true,
      consumeAndSend: async () => true,
      onCaughtUp: () => {
        cutSpool.ack(12, 1)
        cutActive = false
      }
    })
    expect(cutSpool.ackedSeq).toBe(12)
    expect(cutPressure).toEqual([true, false])

    // File read failure during flow replay reports spool-unreadable, never clean exit.
    const { managed, stdout, exit } = fakeManaged()
    const badPath = join(dir, 'corrupt.ndjson')
    const relay = new ProviderRelay({
      relayId: 'r-bad-file',
      chatKey: 'chat-bad',
      managed,
      spoolPath: badPath,
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())
    stdout.write('line-1\nline-2\nline-3\n')
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(4))
    await relay.detach()
    // Truncate spool file to corrupt/lose records 2 and 3.
    writeFileSync(badPath, '1 line-1\n')
    const cap = createNdjsonCapture()
    await relay.attach('app-bad', cap.stream, 0, {
      attachmentId: 'att-bad',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(cap.events.length).toBeGreaterThanOrEqual(1))
    stdout.end()
    exit(0)
    await vi.waitFor(() => expect(cap.events.some((e) => e.event === 'relayExit')).toBe(true))
    const exitEvent = cap.events.find((e) => e.event === 'relayExit')
    expect(exitEvent?.payload.error).toBe('spool-unreadable')
  })

  it('keeps legacy attach byte-for-byte unchanged and gates providerRelayFlowControl on protocol v68 over real DaemonServer', async () => {
    if (process.platform === 'win32') {
      return
    }
    const startDaemon = async (protocolVersion: number) => {
      const subDir = mkdtempSync(join(dir, `daemon-v${protocolVersion}-`))
      const socketPath = getDaemonSocketPath(subDir)
      const tokenPath = join(subDir, 'test.token')
      const server = new DaemonServer({
        socketPath,
        tokenPath,
        protocolVersion,
        spawnSubprocess: () => {
          throw new Error('no terminals here')
        }
      })
      await server.start()
      const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
      await client.ensureConnected()
      cleanups.push(async () => {
        client.disconnect()
        await server.shutdown()
      })
      return client
    }

    // Old v67 daemon does NOT advertise providerRelayFlowControl and rejects relayCredit + flow attach.
    const oldClient = await startDaemon(PROVIDER_RELAY_FLOW_CONTROL_PROTOCOL_VERSION - 1)
    expect(oldClient.getDaemonIdentity()?.providerRelay).toBe(true)
    expect(oldClient.getDaemonIdentity()?.providerRelayFlowControl).toBeUndefined()
    await expect(
      oldClient.request('relayCredit', {
        relayId: 'r-none',
        attachmentId: 'att-1',
        grantId: 1,
        creditBytes: 1024
      })
    ).rejects.toThrow(/unsupported/i)

    // New v68 daemon advertises providerRelayFlowControl and accepts relayCredit.
    const newClient = await startDaemon(PROTOCOL_VERSION)
    expect(newClient.getDaemonIdentity()?.providerRelayFlowControl).toBe(true)
    const staleRes = await newClient.request<ProviderRelayCreditResult>('relayCredit', {
      relayId: 'r-missing',
      attachmentId: 'att-1',
      grantId: 1,
      creditBytes: 1024
    })
    expect(staleRes).toEqual({ applied: false, availableBytes: 0, lastGrantId: 0 })

    // Verify legacy attach wire format has zero attachmentId keys in both binary and NDJSON modes.
    const { managed, stdout, exit } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-legacy',
      chatKey: 'chat-legacy',
      managed,
      spoolPath: join(dir, 'r-legacy.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())
    stdout.write('legacy-one\nlegacy-two\n')
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(3))

    const legacyNdjson = createNdjsonCapture()
    const legacyResult: ProviderRelayAttachResult = await relay.attach(
      'old-app',
      legacyNdjson.stream,
      0
    )
    expect(legacyResult.replayThroughSeq).toBe(2)
    expect(legacyNdjson.events).toEqual([
      {
        type: 'event',
        event: 'relayData',
        sessionId: 'r-legacy',
        payload: { seq: 1, line: 'legacy-one' }
      },
      {
        type: 'event',
        event: 'relayData',
        sessionId: 'r-legacy',
        payload: { seq: 2, line: 'legacy-two' }
      }
    ])
    stdout.end()
    exit(0)
    await vi.waitFor(() =>
      expect(legacyNdjson.events.some((e) => e.event === 'relayExit')).toBe(true)
    )
    const legacyExit = legacyNdjson.events.find((e) => e.event === 'relayExit')
    expect('attachmentId' in (legacyExit?.payload ?? {})).toBe(false)

    // Verify stale attachmentId ack on legacy attach is ignored, while legacy ack advances ackedSeq.
    relay.ack(2, undefined, { attachmentId: 'stale-flow-id' })
    expect(relay.info().ackedSeq).toBe(0)
    // A second legacy attach to an exited relay with unacked output still receives relayExit.
    const legacySecond = createNdjsonCapture()
    await relay.attach('old-app-2', legacySecond.stream, 0)
    expect(legacySecond.events.some((e) => e.event === 'relayExit')).toBe(true)
    relay.ack(2)
    expect(relay.info().ackedSeq).toBe(2)
    expect(jsonProperty(legacyExit, 'event')).toBe('relayExit')
  })

  it('starts managed close immediately without waiting on disk, charges decoded UTF-8 bytes, handles keepFrom past 1 MiB, and re-checks answered approvals after credit waits', async () => {
    // 1. Invalid UTF-8 bytes expand 3x to U+FFFD; decoded wire bytes must be charged in memory pump.
    const invalidRun = createRelay('r-utf8')
    const utf8Cap = createNdjsonCapture()
    await invalidRun.relay.attach('app-utf8', utf8Cap.stream, 0, {
      attachmentId: 'att-utf8',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    // Two lines of 100 KiB 0x80 expand to 300 KiB UTF-8 each: first admitted as oversize, second waits.
    const badChunk = Buffer.concat([Buffer.alloc(100 * 1024, 0x80), Buffer.from('\n')])
    invalidRun.stdout.write(badChunk)
    invalidRun.stdout.write(badChunk)
    await vi.waitFor(() => expect(reassembledLines(utf8Cap.events).length).toBe(1))
    await tick()
    await tick()
    expect(reassembledLines(utf8Cap.events).length).toBe(1)

    // 2. close('brief') starts managed close synchronously without waiting on spool detach I/O.
    const closePromise = invalidRun.relay.close('brief')
    expect(invalidRun.closed()).toBe(1)
    await closePromise

    // 3. Flow control rejects held:true acks, while ordinary keepFrom past 1 MiB cuts without deadlocking.
    const keepRun = createRelay('r-keep')
    const keepCap = createNdjsonCapture()
    await keepRun.relay.attach('app-keep', keepCap.stream, 0, {
      attachmentId: 'att-keep',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    expect(() => keepRun.relay.ack(1, 1, { held: true, attachmentId: 'att-keep' })).toThrow(
      /unsupported with flow control/i
    )
    const bigLine = 'k'.repeat(128 * 1024)
    let grantId = 1
    for (let i = 1; i <= 12; i++) {
      keepRun.stdout.write(`${i}:${bigLine}\n`)
      await vi.waitFor(() => expect(reassembledLines(keepCap.events).length).toBe(i))
      keepRun.relay.credit('app-keep', {
        attachmentId: 'att-keep',
        grantId: grantId++,
        creditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
      })
      keepRun.relay.ack(i, 1, { attachmentId: 'att-keep' })
    }
    expect(reassembledLines(keepCap.events).length).toBe(12)

    // 4. Credit-blocked relayPending and file replay both re-check approval answer state after credit waits.
    const approvalRun = createRelay('r-approval')
    const reqLine =
      '{"id":7,"method":"item/commandExecution/requestApproval","params":{"itemId":"item-7"}}'
    approvalRun.stdout.write(`${reqLine}\n`)
    await vi.waitFor(() => expect(approvalRun.relay.info().nextSeq).toBe(2))
    const approvalCap = createNdjsonCapture()
    await approvalRun.relay.attach('app-appr', approvalCap.stream, 0, {
      attachmentId: 'att-appr',
      initialCreditBytes: 0
    })
    await tick()
    expect(approvalCap.events.length).toBe(0)
    // Answer the approval while relayPending and file replay are both paused waiting for credit.
    approvalRun.relay.write('{"id":7,"result":{"decision":"accept"}}\n')
    await vi.waitFor(() => expect(approvalRun.relay.info().pendingCount).toBe(0))
    approvalRun.relay.credit('app-appr', {
      attachmentId: 'att-appr',
      grantId: 1,
      creditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(reassembledLines(approvalCap.events).length).toBe(1))
    expect(approvalCap.events.some((e) => e.event === 'relayPending')).toBe(false)
    expect(reassembledLines(approvalCap.events)[0]?.line).toBe('')

    // 5. waitAndReplaySpoolFile clears its cancel hook on completion so replay closures are not retained.
    const replayPath = join(dir, 'replay-clear.ndjson')
    const spoolFile = new SpoolFile(replayPath, {
      acked: () => 0,
      restore: () => {},
      pendingChanged: () => {}
    })
    spoolFile.write({ seq: 1, line: 'hello', bytes: 5 })
    const cancels: ((() => void) | null)[] = []
    const highest = await waitAndReplaySpoolFile({
      path: replayPath,
      fromSeq: 0,
      acked: () => 0,
      file: spoolFile,
      reader: new SpoolReaderSlot(),
      current: () => true,
      setCancel: (cancel) => cancels.push(cancel),
      deliver: () => {},
      onLost: () => {}
    })
    expect(highest).toBe(1)
    expect(cancels.at(-1)).toBeNull()
    await spoolFile.dispose()

    // 6. A throwing socket.write during flow pump detaches cleanly instead of rejecting unhandled.
    const errRun = createRelay('r-err')
    errRun.stdout.write('boom\n')
    await vi.waitFor(() => expect(errRun.relay.info().nextSeq).toBe(2))
    const throwingSocket = {
      write: () => {
        throw new Error('ERR_STREAM_WRITE_AFTER_END')
      },
      once: () => throwingSocket,
      off: () => throwingSocket,
      destroyed: false
    }
    await errRun.relay.attach('app-err', { socket: throwingSocket }, 0, {
      attachmentId: 'att-err',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(errRun.relay.attachedClientId).toBeNull())
  })

  it('waits on socket drain without losing pieces during flow-controlled delivery', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-drain',
      chatKey: 'chat-drain',
      managed,
      spoolPath: join(dir, 'r-drain.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    stdout.write('first\nsecond\nthird\n')
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(4))

    let needDrain = true
    const drains = new Set<() => void>()
    const chunks: string[] = []
    const socket = {
      write: (chunk: string | Uint8Array) => {
        chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
        return !needDrain
      },
      once: (event: 'close' | 'drain', listener: () => void) => {
        if (event === 'drain') {
          drains.add(listener)
        }
        return socket
      },
      off: (_event: 'close' | 'drain', listener: () => void) => {
        drains.delete(listener)
        return socket
      },
      destroyed: false,
      get writableNeedDrain() {
        return needDrain
      }
    }

    await relay.attach('app-drain', { socket }, 0, {
      attachmentId: 'att-drain',
      initialCreditBytes: RELAY_FLOW_INITIAL_CREDIT_BYTES
    })
    await vi.waitFor(() => expect(chunks.length).toBe(1))
    await tick()
    // Second record waits until socket drains.
    expect(chunks.length).toBe(1)

    needDrain = false
    for (const fn of Array.from(drains)) {
      drains.delete(fn)
      fn()
    }
    await vi.waitFor(() => expect(chunks.length).toBe(3))
    const parsed = chunks.map((c) => toDecodedRelayEvent(JSON.parse(c.trim())))
    expect(parsed.map((p) => p.payload.line)).toEqual(['first', 'second', 'third'])
    expect(parsed.every((p) => p.payload.attachmentId === 'att-drain')).toBe(true)
  })
})
