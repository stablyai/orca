/* oxlint-disable curly, no-unused-vars, typescript/no-explicit-any -- throwaway measuring code */
import { writeFileSync } from 'node:fs'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { subscribeRemoteRuntimeTransport } from '#shared/remote-runtime/requests/remote-runtime-subscription-transport'
// The app's own client, over the server's real socket. Nothing between the socket and the terminal is replaced.
const [code, handle, outFile] = process.argv.slice(2)
async function run() {
  const offer = parsePairingCode(code!)
  if (!offer) throw new Error('no pairing offer')
  const connection = pairedRuntimeConnectionFromOffer(offer)
  const { session, terminal } = pane()
  const count: any = { live: 0, pushed: 0, answers: 0, bytes: 0, closed: null, error: null }
  ;(globalThis as any).window.api.runtimeEnvironments = {
    subscribe: async (a: any, on: any) => {
      const s = await subscribeRemoteRuntimeTransport(connection, a.method, a.params, a.timeoutMs, {
        ...on,
        onBinary: (b: Uint8Array) => {
          count.bytes += b.length
          on.onBinary(b)
        }
      })
      return { ...s, unsubscribe: () => s.close() }
    }
  }
  const write = terminal.write.bind(terminal)
  Object.assign(count, { asked: 0, parsed: 0, last: [], waits: 0 })
  ;(terminal as any).write = (d: any, c: any) => {
    count.asked += d.length
    count.last = [...count.last, [Date.now(), d.length, String(d).slice(-30)]].slice(-4)
    write(d, () => {
      count.parsed += d.length
      c?.()
    })
  }
  const p = createPtyOutputProcessor({ onTitleChange() {}, onBell() {} } as any)
  const cb: any = {
    onData: (d: string, m: any) => {
      count.live += d.length
      session.dataCallback(d, m)
    },
    onReplayData: (d: string, m: any) => {
      count.pushed++
      session.replayDataCallback(d, m)
    }
  }
  const mux: any = new RemoteRuntimeTerminalMultiplexer('lab', () => {})
  const stream = await mux.subscribeTerminal({
    terminal: handle!,
    client: { id: 'lab', type: 'desktop' },
    viewport: { cols: 100, rows: 24 },
    inputSessionId: 'lab-input',
    reportsPaneVisibility: true,
    callbacks: {
      onData: (d: string, m: any) => p.processData(d, cb, {}, m),
      onSnapshot: (d: string, m: any) => {
        if (d || m?.pendingEscapeTailAnsi) p.processData(d, cb, snapshotReplayOptions(m))
      },
      onOutputSkipped: () => (p as any).noteSkippedOutput?.(),
      onPausedOutputDropped: () => session.handleRemotePausedOutputDropped(),
      onError: (e: any) => {
        count.error = String(e)
      },
      onTransportClose: (e: any) => {
        count.closed = JSON.stringify(e ?? null)
      }
    }
  })
  session.transport.serializeBufferOutcome = async (o: any) => {
    count.answers++
    return stream.serializeBufferOutcome(o)
  }
  stream.claimViewport(100, 24)
  setInterval(() => {
    const b = terminal.buffer.active
    const rows: string[] = []
    for (let y = b.baseY; y < b.baseY + terminal.rows; y++)
      rows.push(b.getLine(y)?.translateToString(true) ?? '')
    count.size = [terminal.cols, terminal.rows]
    count.base = [b.baseY, b.cursorY, b.length, b.viewportY]
    writeFileSync(outFile!, JSON.stringify({ at: Date.now(), ...count, rows }))
  }, 500)
  console.log('subscribed')
}
run().catch((e) => {
  console.error(e)
  process.exit(1)
})
