import { Readable, Writable } from 'node:stream'
import { MessageChannel, parentPort, workerData } from 'node:worker_threads'
import { VibeHistoryLease } from './vibe-history-lease'

export type VibeLeaseResponse =
  | { home: string }
  | { started: true }
  | { output: Uint8Array | null }
  | { released: true }
  | { failed: string }
  | { error: string; code?: string }

export function acquireVibeHistoryLease() {
  if (!parentPort) {
    return new VibeHistoryLease()
  }
  if (workerData?.vibeHistoryOwner !== true) {
    throw new Error('Vibe history worker has no resource owner')
  }
  const { port1, port2 } = new MessageChannel()
  parentPort.postMessage({ type: 'vibe-history-lease', port: port2 }, [port2])
  let answer: ((reply: VibeLeaseResponse) => void) | undefined
  let closed = false
  const stdout = new Readable({
    read() {
      port1.postMessage({ type: 'read' })
    }
  })
  const stdin = new Writable({
    decodeStrings: false,
    write(chunk: string, _encoding, done) {
      port1.postMessage({ type: 'write', data: chunk })
      done()
    }
  })
  let failed!: (error: Error) => void
  const failure = new Promise<Error>((resolve) => {
    failed = resolve
  })
  const receive = (): Promise<VibeLeaseResponse> =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error('Vibe history owner closed'))
        return
      }
      answer = (reply) => {
        if ('error' in reply) {
          reject(Object.assign(new Error(reply.error), { code: reply.code }))
        } else {
          resolve(reply)
        }
      }
    })
  const home = receive().then((reply) => {
    if (!('home' in reply)) {
      throw new Error('Vibe history owner did not allocate a home')
    }
    return reply.home
  })
  port1.on('message', (reply: VibeLeaseResponse) => {
    if ('failed' in reply) {
      failed(new Error(reply.failed))
    } else if ('output' in reply) {
      stdout.push(reply.output === null ? null : Buffer.from(reply.output))
    } else {
      answer?.(reply)
      answer = undefined
    }
  })
  port1.on('close', () => {
    closed = true
    failed(new Error('Vibe history owner closed'))
    answer?.({ error: 'Vibe history owner closed' })
  })
  return {
    home,
    async start(command: string, env: NodeJS.ProcessEnv) {
      const next = receive()
      port1.postMessage({ type: 'start', command, env })
      const reply = await next
      if (!('started' in reply)) {
        throw new Error('Vibe history owner did not start a reader')
      }
      for (const stream of [stdin, stdout]) {
        stream.on('error', failed)
      }
      return { stdin, stdout, failed: failure }
    },
    async release() {
      try {
        const next = receive()
        port1.postMessage({ type: 'release' })
        await next
      } finally {
        port1.close()
      }
    }
  }
}
