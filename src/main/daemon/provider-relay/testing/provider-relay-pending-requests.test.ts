import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelayPendingRequests } from '../provider-relay-pending-requests'

function fakeManaged(): {
  managed: ManagedProviderProcess
  stdout: PassThrough
  stdin: PassThrough
  exit: () => void
} {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  let onExit: (exit: { code: number; signal: null; processless: boolean }) => void = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay reads only these members of the managed process.
  const managed = {
    child: { stdout, stdin, pid: 4242 },
    onExit: (listener: typeof onExit) => {
      onExit = listener
    },
    stderrTail: () => '',
    close: async () => ({ root: 'exited', tree: null })
  } as unknown as ManagedProviderProcess
  return {
    managed,
    stdout,
    stdin,
    exit: () => onExit({ code: 0, signal: null, processless: false })
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('provider relay pending requests', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-pending-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps an unanswered agent request through a spool ack and reattach, until the client answers it', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-1',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-1.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    const stream = { socket: new PassThrough() }
    await relay.attach('app-1', stream, 0)
    relay.write('{"id":41,"method":"turn/start","params":{}}\n')
    stdout.write('{"method":"item/started","params":{"item":{"id":"i1"}}}\n')
    stdout.write(
      '{"id":0,"method":"item/commandExecution/requestApproval","params":{"itemId":"i1"}}\n'
    )
    stdout.write(
      '{"type":"control_request","request_id":"perm-1","request":{"subtype":"can_use_tool"}}\n'
    )
    await tick()
    relay.ack(3)
    await relay.detach()

    const reattached = await relay.attach('app-2', stream, 3)
    expect(reattached.pending).toEqual([2, 3])
    expect(reattached.maxClientRequestId).toBe(41)

    stdout.write('{"method":"serverRequest/resolved","params":{"threadId":"t","requestId":0}}\n')
    await tick()
    expect(relay.info().pendingCount).toBe(1)
    relay.write(
      '{"type":"control_response","response":{"subtype":"success","request_id":"perm-1"}}\n'
    )
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(0))
    await relay.dispose()
  })

  it("asks a paused relay's client again until it acks, so one short answer never stalls the agent", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { managed, stdout } = fakeManaged()
      const relay = new ProviderRelay({
        relayId: 'r-nudge',
        chatKey: 'chat',
        managed,
        spoolPath: join(dir, 'r-nudge.ndjson'),
        onSettled: () => {},
        onDetached: () => {}
      })
      const socket = new PassThrough()
      let asks = 0
      socket.on('data', (chunk: Buffer) => {
        asks += chunk.toString().split('"relayAckWanted"').length - 1
      })
      await relay.attach('app-1', { socket }, 0)
      const line = `${'x'.repeat(64 * 1024)}\n`
      for (let i = 0; i < 20; i++) {
        stdout.write(line)
      }
      await vi.waitFor(() => expect(stdout.isPaused()).toBe(true))
      expect(asks).toBe(1)
      // The answer falls short: half the cap is still held, so the spool alone would not ask again.
      relay.ack(2)
      vi.advanceTimersByTime(2_000)
      expect(asks).toBe(2)
      relay.ack(relay.info().nextSeq - 1)
      await vi.waitFor(() => expect(stdout.isPaused()).toBe(false))
      const resumed = asks
      vi.advanceTimersByTime(60_000)
      expect(asks).toBe(resumed)
      await relay.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('never replays a request the client already answered, while an unanswered one is still asked', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-5',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-5.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    stdout.write(
      '{"id":0,"method":"item/commandExecution/requestApproval","params":{"n":"answered-rpc"}}\n'
    )
    stdout.write(
      '{"type":"control_request","request_id":"p1","request":{"n":"answered-control"}}\n'
    )
    stdout.write('{"id":1,"method":"session/request_permission","params":{"n":"still-owed"}}\n')
    stdout.write('{"method":"item/agentMessage/delta","params":{"n":"plain-line"}}\n')
    await tick()
    relay.write('{"id":0,"result":{"decision":"accept"}}\n')
    relay.write('{"type":"control_response","response":{"subtype":"success","request_id":"p1"}}\n')
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    // Quit before any ack: the whole spool replays to the next app.
    await relay.detach()

    const socket = new PassThrough()
    const sent: Buffer[] = []
    socket.on('data', (chunk: Buffer) => sent.push(chunk))
    const reattached = await relay.attach('app-2', { socket }, 0)
    await tick()
    const replay = Buffer.concat(sent).toString()
    expect(reattached.pending).toEqual([3])
    expect(replay).not.toContain('answered-rpc')
    expect(replay).not.toContain('answered-control')
    expect(replay).toContain('still-owed')
    expect(replay).toContain('plain-line')
    await relay.dispose()
  })

  it('pauses an agent owed 256 answers, and still drains its tail once it exits', async () => {
    const { managed, stdout, exit } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-2',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-2.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    for (let id = 0; id < 256; id++) {
      stdout.write(`{"id":${id},"method":"session/request_permission","params":{}}\n`)
    }
    await tick()
    expect(relay.info().pendingCount).toBe(256)
    expect(stdout.isPaused()).toBe(true)

    exit()
    expect(stdout.isPaused()).toBe(false)
    for (let id = 256; id < 600; id++) {
      stdout.write(`{"id":${id},"method":"session/request_permission","params":{}}\n`)
    }
    await tick()
    expect(stdout.isPaused()).toBe(false)
    await relay.dispose()
  })

  it('stops a superseded attach from sending once another client takes the relay over', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-5',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-5.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-0', { socket: new PassThrough() }, 0)
    const big = 'z'.repeat(3 * 1024 * 1024)
    stdout.write(`{"type":"control_request","request_id":"p","request":{"input":"${big}"}}\n`)
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    const slow = new PassThrough({
      // Never completes a write, like a full socket.
      transform(chunk) {
        this.push(chunk)
      }
    })
    Object.defineProperty(slow, 'writableNeedDrain', { value: true })
    let slowWrites = 0
    slow.on('data', () => slowWrites++)
    const first = relay.attach('app-1', { socket: slow }, 0).then(
      () => 'attached',
      (error: unknown) => String(error)
    )
    await vi.waitFor(() => expect(slowWrites).toBe(1))
    const fast = new PassThrough()
    let fastWrites = 0
    fast.on('data', () => fastWrites++)
    await relay.attach('app-2', { socket: fast }, 0)
    slow.emit('drain')
    expect(await first).toContain('superseded')
    expect(slowWrites).toBe(1)
    // 4 held-request pieces plus 4 replayed spool pieces, each once, then one ask to ack the 3 MiB it now holds.
    expect(fastWrites).toBe(9)
    await relay.dispose()
  })

  it('finishes a replay while a terminal keeps the shared stream from ever draining', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-7',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-7.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    for (let n = 1; n <= 200; n++) {
      stdout.write(`{"method":"note","params":{"n":${n},"text":"${'x'.repeat(1024)}"}}\n`)
    }
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(201))
    let received = ''
    let printing = true
    const socket = new Writable({
      highWaterMark: 1,
      write: (chunk: Buffer, _encoding, done) => {
        received += chunk.toString('utf8')
        setImmediate(done)
      }
    })
    const print = (): void => void socket.write('terminal\n', () => printing && print())
    print()
    print()
    try {
      expect((await relay.attach('app-1', { socket }, 0)).replayThroughSeq).toBe(200)
      const seqs = (): number[] =>
        [...received.matchAll(/"event":"relayData".*?"seq":(\d+)/g)].map((match) =>
          Number(match[1])
        )
      await vi.waitFor(() => expect(seqs().at(-1)).toBe(200))
      expect(seqs()).toEqual(Array.from({ length: 200 }, (_, index) => index + 1))
    } finally {
      printing = false
    }
    await relay.dispose()
  })

  it('sends a line the agent prints during a takeover to the new client exactly once', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-6',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-6.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-0', { socket: new PassThrough() }, 0)
    stdout.write('{"id":7,"method":"session/request_permission","params":{}}\n')
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    const socket = new PassThrough()
    let needDrain = true
    Object.defineProperty(socket, 'writableNeedDrain', { get: () => needDrain })
    let received = ''
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8')
    })
    const attached = relay.attach('app-1', { socket }, 1)
    stdout.write('{"method":"note","params":{}}\n')
    await tick()
    needDrain = false
    socket.emit('drain')
    await attached
    const dataSeqs = received
      .split('\n')
      .filter((frame) => frame.includes('"relayData"'))
      .map((frame) => {
        const event: { payload?: { seq?: number } } = JSON.parse(frame)
        return event.payload?.seq
      })
    expect(dataSeqs).toEqual([2])
    await relay.dispose()
  })

  it('holds Pi extension_ui_request dialogs until extension_ui_response and never holds decorations', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-pi-dialogs',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-pi-dialogs.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    // Fire-and-forget decorations (including Pi's wire snake_case set_editor_text) are never held.
    stdout.write('{"type":"extension_ui_request","id":"dec-1","method":"notify","message":"hi"}\n')
    stdout.write(
      '{"type":"extension_ui_request","id":"dec-2","method":"setStatus","statusKey":"k","statusText":"v"}\n'
    )
    stdout.write(
      '{"type":"extension_ui_request","id":"dec-3","method":"setWidget","widgetKey":"w","widgetLines":["a"]}\n'
    )
    stdout.write('{"type":"extension_ui_request","id":"dec-4","method":"setTitle","title":"t"}\n')
    stdout.write(
      '{"type":"extension_ui_request","id":"dec-5","method":"setEditorText","text":"x"}\n'
    )
    stdout.write(
      '{"type":"extension_ui_request","id":"dec-6","method":"set_editor_text","text":"y"}\n'
    )
    await tick()
    expect(relay.info().pendingCount).toBe(0)

    // Dialog methods (confirm, select with array options, input, editor) are held across ack + reattach.
    stdout.write(
      '{"type":"extension_ui_request","id":"dlg-1","method":"confirm","title":"Confirm?"}\n'
    )
    stdout.write(
      '{"type":"extension_ui_request","id":"dlg-2","method":"select","title":"Pick","options":["A","B"]}\n'
    )
    stdout.write('{"type":"extension_ui_request","id":3,"method":"input","title":"Name"}\n')
    await tick()
    expect(relay.info().pendingCount).toBe(3)
    relay.ack(9)
    await relay.detach()

    const socket = new PassThrough()
    const reattached = await relay.attach('app-2', { socket }, 9)
    expect(reattached.pending).toEqual([7, 8, 9])

    relay.write('{"type":"extension_ui_response","id":"dlg-1","confirmed":true}\n')
    relay.write('{"type":"extension_ui_response","id":"dlg-2","value":"A"}\n')
    relay.write('{"type":"extension_ui_response","id":3,"value":"ok"}\n')
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(0))

    // Answered dialogs are never replayed even when the spool was not acked past them.
    stdout.write(
      '{"type":"extension_ui_request","id":"dlg-4","method":"editor","title":"Edit","prefill":"a"}\n'
    )
    await tick()
    relay.write('{"type":"extension_ui_response","id":"dlg-4","value":"b"}\n')
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(0))
    await relay.detach()

    const replaySocket = new PassThrough()
    const chunks: Buffer[] = []
    replaySocket.on('data', (chunk: Buffer) => chunks.push(chunk))
    const afterAnswer = await relay.attach('app-3', { socket: replaySocket }, 9)
    await tick()
    expect(afterAnswer.pending).toEqual([])
    expect(Buffer.concat(chunks).toString('utf8')).not.toContain('dlg-4')
    await relay.dispose()
  })
})

/** One JSON-RPC line as the agent or client writes it. */
type RpcLine = Record<string, unknown>

describe('provider relay kept lines', () => {
  const agent = (pending: ProviderRelayPendingRequests, seq: number, message: RpcLine): void =>
    pending.observeAgentLine({ seq, line: JSON.stringify(message) })
  it('answers a housekeeping request itself only while no app is attached, and never replays it', () => {
    const pending = new ProviderRelayPendingRequests()
    const replies = { 'craft/drainMidTurnQueue': { messages: [], hasQueuedPrompt: false } }
    pending.kept.configure({ answers: [], lines: [], outstanding: ['session/prompt'], replies })
    const written: string[] = []
    let attached = false
    pending.toAgent = (line) => !attached && written.push(line) > 0
    const drain = { id: 9, method: 'craft/drainMidTurnQueue', params: {} }
    agent(pending, 1, drain)
    expect(written.map((line) => JSON.parse(line))).toEqual([
      { jsonrpc: '2.0', id: 9, result: replies['craft/drainMidTurnQueue'] }
    ])
    expect(pending.records()).toEqual([])
    expect(pending.answered.replayed({ seq: 1, line: JSON.stringify(drain) }).line).toBe('')
    // An attached app answers it as usual.
    attached = true
    agent(pending, 2, { ...drain, id: 10 })
    expect(pending.records().map((record) => record.seq)).toEqual([2])
  })

  it('never answers a request that asks the person, whatever the spec names', () => {
    for (const method of [
      'session/request_permission',
      '_x.ai/exit_plan_mode',
      'cursor/ask_question'
    ]) {
      const pending = new ProviderRelayPendingRequests()
      pending.kept.configure({ answers: [], lines: [], outstanding: [], replies: { [method]: {} } })
      const written: string[] = []
      pending.toAgent = (line) => written.push(line) > 0
      agent(pending, 1, { id: 3, method, params: {} })
      expect(written).toEqual([])
      expect(pending.records().map((record) => record.seq)).toEqual([1])
    }
  })

  it('keys kept answers, updates, and multi-session outstanding prompts per sessionId and evicts on session/close', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({
      answers: ['session/new', 'session/resume', 'session/set_config_option'],
      lines: ['"sessionUpdate":"config_option_update"'],
      outstanding: ['session/prompt'],
      requests: ['session/set_model', 'session/resume', 'authenticate'],
      note: 'spec-key-1',
      perSession: true
    })
    const client = (msg: Record<string, unknown>) =>
      pending.observeClientData(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
    const agent = (seq: number, msg: Record<string, unknown>) =>
      pending.observeAgentLine({ seq, line: JSON.stringify({ jsonrpc: '2.0', ...msg }) })

    client({ id: 1, method: 'authenticate', params: { methodId: 'gemini-api-key' } })
    agent(1, { id: 1, result: {} })
    client({ id: 2, method: 'session/new', params: { cwd: '/a' } })
    agent(2, {
      id: 2,
      result: { sessionId: 'sA', configOptions: [{ id: 'model', currentValue: 'm1' }] }
    })
    client({ id: 3, method: 'session/resume', params: { sessionId: 'sB', cwd: '/b' } })
    agent(3, { id: 3, result: { configOptions: [{ id: 'model', currentValue: 'm2' }] } })
    agent(4, {
      method: 'session/update',
      params: {
        sessionId: 'sA',
        update: { sessionUpdate: 'config_option_update', configOptions: [] }
      }
    })
    client({ id: 4, method: 'session/set_model', params: { sessionId: 'sB', modelId: 'm3' } })
    agent(5, { id: 4, result: {} })
    // Two overlapping steered prompts in sA (one answered while detached, one still running) + two in sB (one answered, one still awaited).
    client({ id: 5, method: 'session/prompt', params: { sessionId: 'sA', prompt: [] } })
    client({ id: 6, method: 'session/prompt', params: { sessionId: 'sA', prompt: [] } })
    client({ id: 7, method: 'session/prompt', params: { sessionId: 'sB', prompt: [] } })
    client({ id: 9, method: 'session/prompt', params: { sessionId: 'sB', prompt: [] } })
    agent(6, { id: 5, result: { stopReason: 'end_turn' } })
    agent(7, { id: 7, result: { stopReason: 'end_turn' } })

    pending.kept.sendOnAttach = true
    const details = pending.kept.attachDetails(5)
    expect(details.launchNote).toBe('spec-key-1')
    expect(details.kept?.map((k) => k.name)).toEqual([
      'q:authenticate',
      'a:session/new:sA',
      'a:session/resume:sB',
      'q:session/resume:sB',
      'l:"sessionUpdate":"config_option_update":sA',
      'q:session/set_model:sB'
    ])
    expect(details.outstanding).toEqual([
      { id: 5, method: 'session/prompt', sessionId: 'sA', answered: true, replayedWhole: true },
      { id: 7, method: 'session/prompt', sessionId: 'sB', answered: true, replayedWhole: true },
      { id: 6, method: 'session/prompt', sessionId: 'sA', replayedWhole: true },
      { id: 9, method: 'session/prompt', sessionId: 'sB', replayedWhole: true }
    ])

    // Closing sB evicts sB's kept lines, answered prompts, AND awaited prompts, leaving sA intact.
    client({ id: 8, method: 'session/close', params: { sessionId: 'sB' } })
    agent(8, { id: 8, result: {} })
    const afterClose = pending.kept.attachDetails(5)
    expect(afterClose.kept?.map((k) => k.name)).toEqual([
      'q:authenticate',
      'a:session/new:sA',
      'l:"sessionUpdate":"config_option_update":sA'
    ])
    expect(afterClose.outstanding).toEqual([
      { id: 5, method: 'session/prompt', sessionId: 'sA', answered: true, replayedWhole: true },
      { id: 6, method: 'session/prompt', sessionId: 'sA', replayedWhole: true }
    ])

    // Normal replacement reuses sessionKeys Set; oversized replacement drops stale line and prunes empty Set.
    agent(9, {
      method: 'session/update',
      params: {
        sessionId: 'sC',
        update: { sessionUpdate: 'config_option_update', configOptions: [] }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Inspecting private map identity in unit test.
    const keys = (pending.kept as unknown as { sessionKeys: Map<string, Set<string>> }).sessionKeys
    const initialSet = keys.get('sC')
    agent(10, {
      method: 'session/update',
      params: {
        sessionId: 'sC',
        update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'x' }] }
      }
    })
    expect(keys.get('sC')).toBe(initialSet)
    agent(11, {
      method: 'session/update',
      params: {
        sessionId: 'sC',
        update: { sessionUpdate: 'config_option_update', blob: 'x'.repeat(1024 * 1024 + 16) }
      }
    })
    expect(pending.kept.attachDetails(5).kept?.some((k) => k.name.endsWith(':sC'))).toBe(false)
    expect(keys.has('sC')).toBe(false)
  })
})
