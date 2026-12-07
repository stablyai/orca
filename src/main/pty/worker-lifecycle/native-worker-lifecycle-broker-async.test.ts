import { ChildProcess } from 'node:child_process'
import { mkdtemp, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startWorkerLifecycleBroker } from './native-worker-lifecycle-broker'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('@orca/process-host', () => ({ spawnProcess: spawn }))

// Only the native child is substituted; real socket custody, framing and broker states execute.
describe.skipIf(process.platform !== 'darwin')('asynchronous native broker retirement', () => {
  let root: string
  let child: ChildProcess
  let output: PassThrough
  let socket: Server
  let socketPath: string
  let abort: AbortController
  let broker: Awaited<ReturnType<typeof startWorkerLifecycleBroker>> | undefined
  let closed: boolean
  let publishReady: boolean
  let listening: ReturnType<typeof Promise.withResolvers<void>>
  let commands: { type: string; id: string }[]

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'broker-async-')))
    abort = new AbortController()
    closed = false
    publishReady = true
    listening = Promise.withResolvers<void>()
    broker = undefined
    commands = []
    spawn.mockImplementation((options: { args: string[] }) => {
      socketPath = options.args[1]
      child = new ChildProcess()
      Object.defineProperty(child, 'pid', { value: 12345 })
      output = new PassThrough()
      const input = new PassThrough()
      Object.defineProperties(child, {
        stdin: { value: input },
        stdout: { value: output },
        stderr: { value: new PassThrough() }
      })
      vi.spyOn(child, 'kill').mockReturnValue(true)
      socket = createServer()
      input.on('data', (chunk: Buffer) => {
        const command = JSON.parse(chunk.toString())
        commands.push(command)
        if (command.type === 'register') {
          send({
            type: 'registered',
            id: command.id,
            anchorMode: command.anchorMode,
            anchorPid: command.anchorPid,
            anchorVersion: 1,
            shellPid: command.shellPid,
            shellVersion: 1
          })
        } else if (command.type === 'activate') {
          send({ type: 'activated', id: command.id })
        }
      })
      input.once('finish', () => {
        socket.close(() => {
          Object.defineProperty(child, 'exitCode', { value: 0 })
          child.emit('exit', 0, null)
          child.emit('close', 0, null)
        })
      })
      socket.listen(socketPath, () => {
        listening.resolve()
        if (publishReady) {
          send({ type: 'ready', protocol: 2, pid: 12345, version: 1 })
        }
      })
      return child
    })
  })

  afterEach(async () => {
    abort.abort()
    broker?.close()
    await broker?.stopped
    await rm(root, { recursive: true, force: true })
  })

  function send(value: unknown) {
    output.write(`${JSON.stringify(value)}\n`)
  }

  async function start(
    onAuthenticated: () => Promise<void>,
    beforeDirectoryCleanup = async () => true
  ) {
    broker = await startWorkerLifecycleBroker({
      executable: '/fixture/native-helper',
      socketRoot: root,
      masterFd: 7,
      signal: abort.signal,
      onAuthenticated,
      beforeDirectoryCleanup,
      onRequest: async () => ({ ok: false }),
      onClosed: () => {
        closed = true
      }
    })
    await broker.register({
      anchorMode: 'shell',
      anchorPid: 10,
      shellPid: 11,
      codexNativePath: '/fixture/codex',
      launcherPaths: []
    })
    return broker
  }

  it.each(['success', 'rejection', 'cancel', 'changed-pin'] as const)(
    'keeps activation unavailable until asynchronous authentication settles: %s',
    async (condition) => {
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let authenticatedCallbacks = 0
      const transport = await start(async () => {
        authenticatedCallbacks++
        entered.resolve()
        await release.promise
      })
      send({ type: 'authenticated', codexPid: 23456, codexVersion: 1 })
      await entered.promise
      send({ type: 'authenticated', codexPid: 23456, codexVersion: 1 })
      expect(() => transport.assertAuthenticated()).toThrow()
      await expect(transport.activate()).rejects.toThrow()
      expect(commands.map((command) => command.type)).toEqual(['register'])
      if (condition === 'rejection') {
        release.reject(new Error('fixture authentication rejected'))
      } else {
        if (condition === 'cancel') {
          abort.abort()
        } else if (condition === 'changed-pin') {
          send({ type: 'authenticated', codexPid: 34567, codexVersion: 1 })
        }
        release.resolve()
      }
      if (condition === 'success') {
        await expect
          .poll(() => {
            try {
              transport.assertAuthenticated()
              return true
            } catch {
              return false
            }
          })
          .toBe(true)
        await transport.activate()
        expect(commands.map((command) => command.type)).toEqual(['register', 'activate'])
        transport.close()
      }
      await expect(transport.stopped).resolves.toBe(true)
      expect(closed).toBe(true)
      expect(authenticatedCallbacks).toBe(1)
      expect(() => transport.assertAuthenticated()).toThrow()
      expect(await readdir(root)).toEqual([])
    }
  )

  it('stops the child before waiting for owned staging and removes its directory only afterward', async () => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<boolean>()
    const transport = await start(
      async () => {},
      () => {
        entered.resolve()
        return release.promise
      }
    )
    const script = join(dirname(socketPath), '.start-owned.sh')
    await writeFile(script, 'fixture staging')
    transport.close()
    await entered.promise
    try {
      expect(closed).toBe(true)
      expect(child.exitCode).toBe(0)
      expect(await readdir(dirname(socketPath))).toEqual(['.start-owned.sh'])
      await unlink(script)
    } finally {
      release.resolve(true)
    }
    await expect(transport.stopped).resolves.toBe(true)
    expect(await readdir(root)).toEqual([])
  })

  it('keeps a cancelled pre-ready broker owned until child close and directory cleanup settle', async () => {
    publishReady = false
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<boolean>()
    let settled = false
    const starting = start(
      async () => {},
      () => {
        entered.resolve()
        return release.promise
      }
    ).finally(() => {
      settled = true
    })
    const rejected = expect(starting).rejects.toThrow('Worker lifecycle native transport closed')
    await listening.promise
    abort.abort()
    await entered.promise
    try {
      expect(closed).toBe(true)
      expect(child.exitCode).toBe(0)
      expect(settled).toBe(false)
      expect(await readdir(root)).toHaveLength(1)
    } finally {
      release.resolve(true)
    }
    await rejected
    expect(await readdir(root)).toEqual([])
  })

  it('retains unknown cleanup without removing its directory or changing the stop result', async () => {
    const transport = await start(
      async () => {},
      async () => false
    )
    transport.close()
    await expect(transport.stopped).resolves.toBe(false)
    expect(child.exitCode).toBe(0)
    expect(await readdir(root)).toHaveLength(1)
    transport.close()
    await expect(transport.stopped).resolves.toBe(false)
  })
})
