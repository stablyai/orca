import '../../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DaemonServer } from '../../../server/daemon-server'
import { getDaemonSocketPath } from '../../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../../protocol/daemon-protocol-version'

const TERMINAL_TEXT = '\x1b[1;32m✔\x1b[0m done ┌──┐ \u{1F680} "q" \\\r\n'

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

/** Each line as raw JSON, so nothing in the current client can hide a framing change. */
function readJsonLines(socket: Socket): () => Promise<Record<string, unknown>> {
  const lines = (async function* () {
    let buffered = Buffer.alloc(0)
    for await (const chunk of socket) {
      buffered = Buffer.concat([buffered, chunk])
      for (let end = buffered.indexOf(0x0a); end !== -1; end = buffered.indexOf(0x0a)) {
        yield JSON.parse(buffered.subarray(0, end).toString('utf8'))
        buffered = buffered.subarray(end + 1)
      }
    }
  })()
  return async () => (await lines.next()).value
}

it('sends NDJSON to a stream client that does not ask for binary frames', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-ndjson-default-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  let emitOutput: ((data: string) => void) | undefined
  let emitExit: ((code: number) => void) | undefined
  const exit = (): void => emitExit?.(0)
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: () => ({
      pid: 44446,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      kill: exit,
      terminateOwnedTree: () => 'unavailable' as const,
      forceKill: exit,
      signal() {},
      onData(callback) {
        emitOutput = callback
      },
      onExit(callback) {
        emitExit = callback
      },
      dispose() {}
    })
  })
  await server.start()
  cleanups.push(() => server.shutdown())

  const openSocket = async (role: 'control' | 'stream') => {
    const socket = connect({ path: socketPath })
    cleanups.push(() => void socket.destroy())
    const nextLine = readJsonLines(socket)
    socket.write(
      `${JSON.stringify({
        type: 'hello',
        version: PROTOCOL_VERSION,
        token: readFileSync(tokenPath, 'utf8').trim(),
        clientId: 'older-app',
        role
      })}\n`
    )
    return { socket, nextLine, hello: await nextLine() }
  }

  const control = await openSocket('control')
  const stream = await openSocket('stream')
  expect(stream.hello).toMatchObject({ type: 'hello', ok: true })
  expect(stream.hello).not.toHaveProperty('streamFraming')

  control.socket.write(
    `${JSON.stringify({
      id: 'create',
      type: 'createOrAttach',
      payload: { sessionId: 'session-1', cols: 80, rows: 24 }
    })}\n`
  )
  expect(await control.nextLine()).toMatchObject({ id: 'create', ok: true })
  emitOutput?.(TERMINAL_TEXT)
  expect(await stream.nextLine()).toMatchObject({
    type: 'event',
    event: 'data',
    sessionId: 'session-1',
    payload: { data: TERMINAL_TEXT }
  })
})
