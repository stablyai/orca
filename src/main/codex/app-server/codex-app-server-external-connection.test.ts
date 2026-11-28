import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { openExternalCodexAppServerConnection } from './codex-app-server-external-connection'
import { initializeCodexAppServerConnection } from './codex-app-server-handshake'

describe.skipIf(process.platform === 'win32')('Codex app-server Unix transport', () => {
  it('lets two clients resume one thread and closes only its own client', async ({
    onTestFinished
  }) => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-codex-'))
    const path = join(directory, 'thread : control.sock')
    const server = createServer()
    const sockets = new WebSocketServer({ server })
    onTestFinished(async () => {
      const stopped = once(server, 'close')
      for (const socket of sockets.clients) {
        socket.terminate()
      }
      sockets.close()
      server.close()
      await stopped
      await rm(directory, { recursive: true, force: true })
    })
    sockets.on('connection', (socket) => {
      let initialized = false
      socket.on('message', (data) => {
        const message = JSON.parse(data.toString())
        const send = (payload: Record<string, unknown>) => socket.send(JSON.stringify(payload))
        switch (message.method) {
          case 'initialize':
            send({ id: message.id, result: { userAgent: 'codex-test' } })
            break
          case 'initialized':
            initialized = true
            break
          case 'thread/resume':
            if (initialized && message.params.threadId === 'original-thread') {
              send({ method: 'thread/started', params: { threadId: 'original-thread' } })
              send({ id: message.id, result: { thread: { id: 'original-thread' } } })
            } else {
              send({ id: message.id, error: { code: -32602, message: 'thread unavailable' } })
            }
            break
          case 'fixture/disconnect':
            socket.close()
            break
        }
      })
    })
    await once(server.listen(path), 'listening')

    const firstClosed: Error[] = []
    const secondClosed: Error[] = []
    const notifications: unknown[] = []
    const first = await openExternalCodexAppServerConnection(path, {
      onClose: (error) => firstClosed.push(error)
    })
    const second = await openExternalCodexAppServerConnection(path, {
      onNotification: (method, params) => notifications.push({ method, params }),
      onClose: (error) => secondClosed.push(error)
    })
    await Promise.all([
      initializeCodexAppServerConnection(first, null),
      initializeCodexAppServerConnection(second, null)
    ])
    const resume = { threadId: 'original-thread' }
    await expect(
      Promise.all([first.request('thread/resume', resume), second.request('thread/resume', resume)])
    ).resolves.toEqual([
      { thread: { id: 'original-thread' } },
      { thread: { id: 'original-thread' } }
    ])
    expect(notifications).toEqual([{ method: 'thread/started', params: resume }])

    await expect(Promise.all([first.close(), first.close()])).resolves.toEqual([true, true])
    expect(firstClosed).toHaveLength(1)
    await expect(second.request('thread/resume', resume)).resolves.toEqual({
      thread: { id: 'original-thread' }
    })
    await expect(
      second.request('fixture/disconnect', undefined, { timeoutMs: null })
    ).rejects.toThrow('Codex app-server socket disconnected')
    expect(second.closed).toBe(true)
    expect(secondClosed).toHaveLength(1)
  })

  it('reports the connection error for a missing socket', async ({ onTestFinished }) => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-codex-'))
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    await expect(
      openExternalCodexAppServerConnection(join(directory, 'absent.sock'))
    ).rejects.toThrow('ENOENT')
  })
})
