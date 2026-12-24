import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'

function fakeManaged() {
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

describe('provider relay Pi dialog eviction cancellation', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-pi-evict-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('cancels evicted Pi dialogs via toAgent only while detached so timeout-less waiters settle', async () => {
    const { managed, stdout, stdin } = fakeManaged()
    const written: string[] = []
    stdin.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')))
    const relay = new ProviderRelay({
      relayId: 'r-pi-evict-cancel',
      chatKey: 'chat',
      managed,
      spoolPath: join(dir, 'r-pi-evict-cancel.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    // While attached, eviction writes nothing to stdin (the attached app already received the dialog).
    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    for (let id = 0; id < 65; id += 1) {
      stdout.write(
        `{"type":"extension_ui_request","id":"att-${id}","method":"confirm","title":"A"}\n`
      )
    }
    await tick()
    expect(relay.info().pendingCount).toBe(64)
    expect(written.join('')).toBe('')
    stdout.write('{"type":"agent_end","messages":[]}\n')
    await tick()
    relay.ack(relay.info().nextSeq - 1)
    await relay.detach()

    // While detached, evicting oldest string and numeric ids writes cancelled extension_ui_response lines.
    stdout.write('{"type":"extension_ui_request","id":"det-str","method":"confirm","title":"D"}\n')
    stdout.write('{"type":"extension_ui_request","id":42,"method":"confirm","title":"D"}\n')
    for (let id = 2; id < 66; id += 1) {
      stdout.write(
        `{"type":"extension_ui_request","id":"det-${id}","method":"confirm","title":"D"}\n`
      )
    }
    await tick()
    expect(relay.info().pendingCount).toBe(64)
    const cancels = written
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(cancels).toEqual([
      { type: 'extension_ui_response', id: 'det-str', cancelled: true },
      { type: 'extension_ui_response', id: 42, cancelled: true }
    ])

    // Evicted dialogs are marked answered so an unacked spool replay never re-asks them.
    const replaySocket = new PassThrough()
    const chunks: Buffer[] = []
    replaySocket.on('data', (chunk: Buffer) => chunks.push(chunk))
    await relay.attach('app-2', { socket: replaySocket }, 0)
    await tick()
    const replayed = Buffer.concat(chunks).toString('utf8')
    expect(replayed).not.toContain('det-str')
    expect(replayed).not.toContain('"id":42')
    await relay.dispose()
  })
})
