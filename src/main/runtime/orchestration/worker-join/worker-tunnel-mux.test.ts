import { describe, expect, it } from 'vitest'
import { TunnelMux, type TunnelStream } from './worker-tunnel-mux'

function readAll(stream: TunnelStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    stream.on('error', reject)
  })
}

describe('worker tunnel mux', () => {
  it('keeps interleaved streams apart end to end and fails them all when the tunnel closes', async () => {
    let worker: TunnelMux | null = null
    const coordinator = new TunnelMux((frame, done) => {
      setImmediate(() => worker!.receive(frame))
      done()
    })
    // Worker side echoes each stream back upper-cased.
    worker = new TunnelMux(
      (frame, done) => {
        setImmediate(() => coordinator.receive(frame))
        done()
      },
      (stream) => {
        const chunks: Buffer[] = []
        stream.on('data', (chunk: Buffer) => chunks.push(chunk))
        stream.on('end', () => stream.end(Buffer.concat(chunks).toString('utf-8').toUpperCase()))
      }
    )
    const a = coordinator.openStream()
    const b = coordinator.openStream()
    const readA = readAll(a)
    const readB = readAll(b)
    a.write('alpha-')
    b.write('beta-')
    a.end('one')
    b.end('two')
    expect(await readA).toBe('ALPHA-ONE')
    expect(await readB).toBe('BETA-TWO')

    const c = coordinator.openStream()
    const failed = new Promise<string>((resolve) =>
      c.on('error', (error: Error & { code?: string }) => resolve(error.code ?? ''))
    )
    coordinator.close()
    expect(await failed).toBe('ECONNRESET')
    expect(() => coordinator.openStream()).toThrow()
  })
})
