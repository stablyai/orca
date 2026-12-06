import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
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

  it('tells the next attach its replay starts inside a cut item only when an ack gave one up', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-cut',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-cut.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    const stream = { socket: new PassThrough() }
    await relay.attach('app-1', stream, 0)
    stdout.write('a\nb\nc\n')
    await tick()
    relay.ack(3, 2)
    await relay.detach()
    expect((await relay.attach('app-2', stream, relay.info().ackedSeq)).truncatedThrough).toBe(
      undefined
    )
    // The client gives up its kept span (the daemon's ask at the file cap): the cursor moves past it.
    relay.ack(3, undefined, { cut: true })
    await relay.detach()
    expect(relay.info().ackedSeq).toBe(3)
    expect((await relay.attach('app-3', stream, 3)).truncatedThrough).toBe(3)
    // A floor that rose past an open item's start on purpose: the cut is just before what it keeps.
    stdout.write('d\ne\nf\n')
    await tick()
    relay.ack(6, 5, { cut: true })
    await relay.detach()
    expect((await relay.attach('app-4', stream, relay.info().ackedSeq)).truncatedThrough).toBe(4)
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

  it('re-arms the six asks only when an ack advances a paused relay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-progress',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-progress.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    try {
      const socket = new PassThrough()
      let asks = 0
      socket.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('"relayAckWanted"') && stdout.isPaused()) {
          asks++
        }
      })
      await relay.attach('app', { socket }, 0)
      for (let n = 0; n < 16; n++) {
        stdout.write(`${'x'.repeat(64 * 1024)}\n`)
      }
      expect(stdout.isPaused()).toBe(true)
      vi.advanceTimersByTime(600_000)
      expect(asks).toBe(6)

      relay.write('{"method":"ping"}\n')
      relay.ack(0)
      vi.advanceTimersByTime(600_000)
      expect(asks).toBe(6)

      // Receipt advances, even though the kept floor prevents any physical release.
      expect(relay.ack(2, 1).ackedThrough).toBe(0)
      vi.advanceTimersByTime(600_000)
      expect(asks).toBe(12)
      relay.ack(2, 1)
      vi.advanceTimersByTime(600_000)
      expect(asks).toBe(12)

      // Releasing those kept lines also earns a window at the same received cursor.
      expect(relay.ack(2).ackedThrough).toBe(2)
      vi.advanceTimersByTime(600_000)
      expect(asks).toBe(18)
      expect(relay.ack(16).ackedThrough).toBe(16)
      expect(stdout.isPaused()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      await relay.dispose()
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

  it('pauses the agent once a megabyte sits unacked, and resumes once acked', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-3',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-3.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    for (let i = 0; i < 1100; i++) {
      stdout.write(`${'x'.repeat(1000)}\n`)
    }
    await tick()
    expect(stdout.isPaused()).toBe(true)
    relay.ack(relay.info().nextSeq - 1)
    expect(stdout.isPaused()).toBe(false)
    await relay.dispose()
  })

  it('detects a held request whose line spilled to disk once it is stitched back', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-4',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-4.ndjson'),
      lineSpillBytes: 1024,
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    const request = `{"type":"control_request","request_id":"big","request":{"subtype":"can_use_tool","input":"${'y'.repeat(20_000)}"}}\n`
    for (let at = 0; at < request.length; at += 500) {
      stdout.write(request.slice(at, at + 500))
    }
    await vi.waitFor(() => expect(relay.info().pendingCount).toBe(1))
    expect(relay.info().nextSeq).toBe(2)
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
    const slow = new PassThrough()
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

  it('releases timed-out Pi dialogs on agent_end and clears held dialogs on agent exit', async () => {
    const { managed, stdout, exit } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-pi-sweep',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-pi-sweep.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    // Unanswered dialogs (e.g. timed out silently inside Pi) are swept by agent_end.
    stdout.write(
      '{"type":"extension_ui_request","id":"to-1","method":"confirm","title":"Timed out","timeout":250}\n'
    )
    stdout.write(
      '{"type":"extension_ui_request","id":"to-2","method":"select","title":"Also timed out","options":["x"]}\n'
    )
    // A JSON-RPC request in another namespace is unaffected by agent_end.
    stdout.write('{"id":"rpc-1","method":"session/request_permission","params":{}}\n')
    await tick()
    expect(relay.info().pendingCount).toBe(3)

    stdout.write('{"type":"agent_end","messages":[{"role":"assistant","content":[]}]}\n')
    await tick()
    expect(relay.info().pendingCount).toBe(1)

    // Swept dialogs are marked answered so an unacked spool replay never re-asks them.
    await relay.detach()
    const replaySocket = new PassThrough()
    const chunks: Buffer[] = []
    replaySocket.on('data', (chunk: Buffer) => chunks.push(chunk))
    const reattached = await relay.attach('app-2', { socket: replaySocket }, 0)
    await tick()
    const replayed = Buffer.concat(chunks).toString('utf8')
    expect(reattached.pending).toEqual([3])
    expect(replayed).not.toContain('to-1')
    expect(replayed).not.toContain('to-2')

    // If the agent dies mid-dialog before agent_end arrives, exit clears the hold.
    stdout.write(
      '{"type":"extension_ui_request","id":"died-1","method":"confirm","title":"Mid-death"}\n'
    )
    await tick()
    expect(relay.info().pendingCount).toBe(2)
    exit()
    expect(relay.info().pendingCount).toBe(0)
    expect(stdout.isPaused()).toBe(false)
    await relay.dispose()
  })

  it('bounds held Pi dialogs below the stdout-pause ceiling so agent_end can always sweep them', async () => {
    const { managed, stdout } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-pi-cap',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-pi-cap.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    // 256 timed-out dialogs evict oldest past 64 and never pause stdout before agent_end arrives.
    for (let id = 0; id < 256; id += 1) {
      stdout.write(
        `{"type":"extension_ui_request","id":"to-${id}","method":"confirm","title":"T","timeout":1}\n`
      )
    }
    await tick()
    expect(relay.info().pendingCount).toBe(64)
    expect(stdout.isPaused()).toBe(false)

    stdout.write('{"type":"agent_end","messages":[]}\n')
    await tick()
    expect(relay.info().pendingCount).toBe(0)

    // Oversized dialogs (>4 MiB) never pin memory or wedge pending.full, yet answers and agent_end
    // still suppress them on pre-ack spool replay.
    relay.ack(relay.info().nextSeq - 1)
    const huge = 'x'.repeat(5 * 1024 * 1024)
    const beforeAns = relay.info().nextSeq - 1
    stdout.write(
      `{"type":"extension_ui_request","id":"huge-ans","method":"confirm","title":"T","message":"${huge}"}\n`
    )
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(beforeAns + 2))
    expect(relay.info().pendingCount).toBe(0)
    relay.write('{"type":"extension_ui_response","id":"huge-ans","confirmed":true}\n')
    await tick()
    await relay.detach()
    const ansSocket = new PassThrough()
    const ansChunks: Buffer[] = []
    ansSocket.on('data', (chunk: Buffer) => ansChunks.push(chunk))
    await relay.attach('app-2', { socket: ansSocket }, beforeAns)
    await tick()
    expect(Buffer.concat(ansChunks).toString('utf8')).not.toContain('huge-ans')

    // While detached, an oversized timed-out dialog never pauses stdout and agent_end sweeps it.
    relay.ack(relay.info().nextSeq - 1)
    await relay.detach()
    const beforeEnd = relay.info().nextSeq - 1
    stdout.write(
      `{"type":"extension_ui_request","id":"huge-end","method":"confirm","title":"T","message":"${huge}","timeout":1}\n`
    )
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(beforeEnd + 2))
    expect(relay.info().pendingCount).toBe(0)
    expect(stdout.isPaused()).toBe(false)
    stdout.write('{"type":"agent_end","messages":[]}\n')
    await vi.waitFor(() => expect(relay.info().nextSeq).toBe(beforeEnd + 3))
    const endSocket = new PassThrough()
    const endChunks: Buffer[] = []
    endSocket.on('data', (chunk: Buffer) => endChunks.push(chunk))
    await relay.attach('app-3', { socket: endSocket }, beforeEnd)
    await tick()
    expect(Buffer.concat(endChunks).toString('utf8')).not.toContain('huge-end')
    await relay.dispose()
  })
})

/** One JSON-RPC line as the agent or client writes it. */
type RpcLine = Record<string, unknown>

describe('provider relay kept lines', () => {
  const agent = (pending: ProviderRelayPendingRequests, seq: number, message: RpcLine): void =>
    pending.observeAgentLine({ seq, line: JSON.stringify(message) })
  const client = (pending: ProviderRelayPendingRequests, message: RpcLine): void => {
    pending.releaseAnswered(pending.observeClientData(`${JSON.stringify(message)}\n`))
  }
  const configUpdate = (value: string): RpcLine => ({
    method: 'session/update',
    params: { update: { sessionUpdate: 'config_option_update', configOptions: [value] } }
  })

  it('keeps the latest start answer and state line, and lists unanswered work requests', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({
      answers: ['session/new', 'session/load'],
      lines: ['"config_option_update"'],
      outstanding: ['session/prompt']
    })
    pending.workMethods = new Set(['session/prompt'])
    // The attaching app's first reattach asks for kept lines.
    pending.kept.sendOnAttach = true
    client(pending, { id: 1, method: 'session/new', params: {} })
    agent(pending, 1, { id: 1, result: { sessionId: 's1' } })
    agent(pending, 2, configUpdate('a'))
    agent(pending, 3, configUpdate('b'))
    // A refused reload leaves the start that stands.
    client(pending, { id: 2, method: 'session/load', params: {} })
    agent(pending, 4, { id: 2, error: { code: -32000, message: 'no' } })
    client(pending, { id: 3, method: 'session/prompt', params: {} })

    expect(pending.kept.records().map((record) => record.seq)).toEqual([1, 3])
    expect(pending.kept.attachDetails(0)).toEqual({
      kept: [
        { seq: 1, name: 'a:session/new' },
        { seq: 3, name: 'l:"config_option_update"' }
      ],
      // Every line since the prompt is in a replay after seq 4; once one is acked, not.
      outstanding: [{ id: 3, method: 'session/prompt', replayedWhole: true }]
    })
    expect(pending.kept.attachDetails(5).outstanding).toEqual([{ id: 3, method: 'session/prompt' }])
    expect(pending.working.size).toBe(1)
    // Kept lines are never held requests, so spool acks and answers can't release them.
    expect(pending.size).toBe(0)

    agent(pending, 5, { id: 3, result: { stopReason: 'end_turn' } })
    expect(pending.working.size).toBe(0)
    // Answered within the replay after seq 4, so the next app can wait on it by id.
    expect(pending.kept.attachDetails(4).outstanding).toEqual([
      { id: 3, method: 'session/prompt', answered: true, replayedWhole: true }
    ])
    expect(pending.kept.attachDetails(5).outstanding).toBeUndefined()
    expect(pending.kept.records().map((record) => record.seq)).toEqual([1, 3])
    // The agent's exit clears held requests, never what the next app needs to open it.
    pending.clear()
    expect(pending.kept.records().map((record) => record.seq)).toEqual([1, 3])
  })

  it('keeps nothing for a malformed spec, and drops a kept line its too-large successor replaced', () => {
    const malformed = new ProviderRelayPendingRequests()
    malformed.kept.configure({ answers: ['session/new'], lines: 'config' })
    malformed.kept.sendOnAttach = true
    client(malformed, { id: 1, method: 'session/new', params: {} })
    agent(malformed, 1, { id: 1, result: { sessionId: 's1' } })
    expect(malformed.kept.records()).toEqual([])

    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({ answers: [], lines: ['"config_option_update"'], outstanding: [] })
    pending.kept.sendOnAttach = true
    agent(pending, 1, configUpdate('a'))
    agent(pending, 2, configUpdate('x'.repeat(1024 * 1024 + 1)))
    expect(pending.kept.records()).toEqual([])
  })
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

  it('answers a held housekeeping request once the app lets go, unless its answer is being written', () => {
    const pending = new ProviderRelayPendingRequests()
    const replies = { 'craft/drainMidTurnQueue': { messages: [], hasQueuedPrompt: false } }
    pending.kept.configure({ answers: [], lines: [], outstanding: [], replies })
    const written: string[] = []
    let attached = true
    // An empty line is the daemon ending an app's cut-off line, a no-op when it ended.
    pending.toAgent = (line) => !attached && (line === '' || written.push(line) > 0)
    // Both arrive while the app still holds the relay; the app is writing its answer to id 2.
    agent(pending, 1, { id: 1, method: 'craft/drainMidTurnQueue', params: {} })
    agent(pending, 2, { id: 2, method: 'craft/drainMidTurnQueue', params: {} })
    const answering = pending.observeClientData(`${JSON.stringify({ id: 2, result: {} })}\n`)
    attached = false
    pending.answerHeld()
    expect(written.map((line) => JSON.parse(line).id)).toEqual([1])
    pending.releaseAnswered(answering)
    expect(pending.records()).toEqual([])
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

  it("never keeps a tool's output that quotes a kept update kind in place of the real update", () => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({
      answers: [],
      lines: [
        '"sessionUpdate":"config_option_update"',
        '"sessionUpdate":"available_commands_update"'
      ],
      outstanding: []
    })
    pending.kept.sendOnAttach = true
    agent(pending, 1, configUpdate('a'))
    const quoted = { sessionUpdate: 'config_option_update', configOptions: ['forged'] }
    agent(pending, 2, {
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call_update', rawOutput: quoted } }
    })
    expect(pending.kept.records().map((record) => record.seq)).toEqual([1])
  })
  it('keeps an accepted request whose answer says nothing, at its answer', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({
      answers: [],
      lines: [],
      outstanding: [],
      requests: ['session/set_model']
    })
    pending.kept.sendOnAttach = true
    client(pending, { id: 1, method: 'session/set_model', params: { modelId: 'refused' } })
    agent(pending, 1, { id: 1, error: { code: -32000, message: 'no' } })
    client(pending, { id: 2, method: 'session/set_model', params: { modelId: 'picked' } })
    agent(pending, 2, { id: 2, result: {} })
    expect(pending.kept.records().map(({ seq, line }) => [seq, JSON.parse(line).params])).toEqual([
      [2, { modelId: 'picked' }]
    ])
  })

  it('preserves a note-only keep spec as launchNote on attach and ignores an empty note', () => {
    const pending = new ProviderRelayPendingRequests()
    pending.kept.configure({ answers: [], lines: [], outstanding: [], note: 'tools=none' })
    expect(pending.kept.attachDetails(0)).toEqual({ launchNote: 'tools=none' })
    pending.kept.sendOnAttach = true
    expect(pending.kept.attachDetails(0)).toEqual({ launchNote: 'tools=none' })

    const empty = new ProviderRelayPendingRequests()
    empty.kept.configure({ answers: [], lines: [], outstanding: [], note: '' })
    expect(empty.kept.attachDetails(0)).toEqual({})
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

describe('a request asking to start an item', () => {
  it('marks only a whole-item approval as not started, until it is answered', () => {
    const pending = new ProviderRelayPendingRequests()
    const ask = (id: number, params: Record<string, unknown>) =>
      pending.observeAgentLine({
        seq: id,
        line: JSON.stringify({ method: 'item/commandExecution/requestApproval', id, params })
      })
    ask(1, { itemId: 'cmd-new' })
    expect(pending.awaitingStart('cmd-new')).toBe(false)
    // A policy naming the start method later reclassifies the request already held.
    pending.setStartMethods(['item/commandExecution/requestApproval'])
    // Writing to a command that already runs names it too, with its own approval id.
    ask(2, { itemId: 'cmd-running', approvalId: 'stdin-1' })
    expect(pending.awaitingStart('cmd-new')).toBe(true)
    expect(pending.awaitingStart('cmd-running')).toBe(false)
    pending.observeAgentLine({
      seq: 3,
      line: JSON.stringify({ method: 'serverRequest/resolved', params: { requestId: 1 } })
    })
    expect(pending.awaitingStart('cmd-new')).toBe(false)
  })
})
