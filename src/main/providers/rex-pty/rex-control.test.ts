import { describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { mkdtemp, rm, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { RexControl, RexRpcGuardRefusal } from './rex-control'
import { RexRpcNotSent } from './rex-rpc-rejection'
import type { Server } from 'node:http'
import {
  rexControlReceiveBudget,
  rexControlWireBudget,
  rexPendingRpcBudget
} from './rex-memory-budget'

// ws forwards HTTP bind errors. Both emitters must be handled until setup settles.
async function listenFixture(server: Server, wss: WebSocketServer, path: string): Promise<void> {
  let rejectBind: (error: Error) => void
  const onError = (error: Error): void => rejectBind(error)
  try {
    await new Promise<void>((resolve, reject) => {
      rejectBind = reject
      server.on('error', onError)
      wss.on('error', onError)
      server.listen(path, resolve)
    })
    await chmod(path, 0o600)
  } finally {
    server.off('error', onError)
    wss.off('error', onError)
  }
}

async function closeFixture(server: Server, wss: WebSocketServer, dir: string): Promise<void> {
  try {
    for (const socket of wss.clients) {
      socket.terminate()
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()))
    await new Promise<void>((resolve) => server.close(() => resolve()))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function expectLostRequest(request: Promise<unknown>): Promise<void> {
  const error = await request.catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(Error)
  expect(error).not.toBeInstanceOf(RexRpcNotSent)
  expect(error).toMatchObject({ message: 'Rex RPC connection lost' })
}

describe.skipIf(process.platform === 'win32')('Rex control transport', () => {
  it('rejects a failed bind and cleans up both fixture servers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-control-bind-'))
    const server = createServer()
    const wss = new WebSocketServer({ server })
    try {
      await expect(listenFixture(server, wss, join(dir, 'missing', 's'))).rejects.toThrow()
    } finally {
      await closeFixture(server, wss, dir)
    }
  })

  it('correlates concurrent replies, validates payloads and never retries an unsettled request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-rex-test-'))
    const path = join(dir, 's')
    const server = createServer()
    const wss = new WebSocketServer({ server })
    let control: RexControl | undefined
    const requests: string[] = []
    const request = z.object({ type: z.literal('request'), id: z.string(), method: z.string() })
    const value = z.object({ value: z.string() })
    wss.on('connection', (socket) => {
      let firstId: string | undefined
      socket.on('message', (raw) => {
        const msg: unknown = JSON.parse(raw.toString())
        if (typeof msg === 'object' && msg !== null && 'type' in msg && msg.type === 'hello') {
          expect(msg).toMatchObject({ api_revision: 31, api_min_revision: 31 })
          socket.send(JSON.stringify({ type: 'welcome', api_revision: 31 }))
          return
        }
        const r = request.parse(msg)
        requests.push(r.method)
        const reply = (id: string, payload: unknown) =>
          socket.send(JSON.stringify({ type: 'response', id, payload }))
        if (r.method === 'first') {
          firstId = r.id
        } else if (r.method === 'second') {
          reply(r.id, { value: 'second' })
          if (firstId) {
            reply(firstId, { value: 'first' })
          }
        } else if (r.method === 'malformed') {
          reply(r.id, { value: 3 })
        } else {
          socket.terminate()
        }
      })
    })
    try {
      await listenFixture(server, wss, path)
      control = await RexControl.connect(path)
      const first = control.call('first', {}, value.parse)
      const second = control.call('second', {}, value.parse)
      await expect(Promise.all([first, second])).resolves.toEqual([
        { value: 'first' },
        { value: 'second' }
      ])
      await expect(control.call('malformed', {}, value.parse)).rejects.toThrow()
      await expectLostRequest(control.call('lost', {}))
      expect(requests).toEqual(['first', 'second', 'malformed', 'lost'])
    } finally {
      control?.close()
      await closeFixture(server, wss, dir)
    }
  })

  it.each([24, 32])(
    'refuses an unreviewed negotiated revision %s before dispatch',
    async (revision) => {
      const dir = await mkdtemp(join(tmpdir(), 'rex-control-revision-'))
      const path = join(dir, 's')
      const server = createServer()
      const wss = new WebSocketServer({ server })
      const messages: string[] = []
      wss.on('connection', (socket) => {
        socket.on('message', (raw) => {
          const msg = JSON.parse(raw.toString())
          messages.push(msg.type)
          socket.send(JSON.stringify({ type: 'welcome', api_revision: revision }))
        })
      })
      try {
        await listenFixture(server, wss, path)
        await expect(RexControl.connect(path)).rejects.toThrow()
        expect(messages).toEqual(['hello'])
        // The wire lease is returned on the asynchronous WebSocket close event.
        await vi.waitFor(() => {
          expect(rexControlWireBudget.usage()).toEqual({ bytes: 0, objects: 0 })
          expect(rexControlReceiveBudget.usage()).toEqual({ bytes: 0, objects: 0 })
        })
      } finally {
        await closeFixture(server, wss, dir)
      }
    }
  )

  it.each(['valid', 'wrong-client', 'not-resumed', 'close', 'guard'] as const)(
    'reconciles control identity without replaying pending RPCs: %s',
    async (mode) => {
      const dir = await mkdtemp(join(tmpdir(), 'rex-control-resume-'))
      const path = join(dir, 's')
      const server = createServer()
      const wss = new WebSocketServer({ server })
      let control: RexControl | undefined
      const notified = vi.fn()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      let resumePeer: WebSocket | undefined
      const requests: string[] = []
      let connections = 0
      const welcome = (id: string, resumed: boolean) =>
        JSON.stringify({
          type: 'welcome',
          api_revision: 31,
          client: { id, reconnect_token: 'fixture-token', resumed }
        })
      wss.on('connection', (socket) => {
        const attempt = ++connections
        socket.on('message', (raw) => {
          const message = JSON.parse(raw.toString())
          if (message.type === 'hello') {
            if (attempt === 1) {
              socket.send(welcome('fixture-client', false))
            } else {
              expect(message.reconnect_token).toBe('fixture-token')
              resumePeer = socket
              if (mode !== 'close' && mode !== 'guard') {
                socket.send(
                  welcome(
                    mode === 'wrong-client' ? 'different-client' : 'fixture-client',
                    mode !== 'not-resumed'
                  )
                )
              }
            }
          } else {
            requests.push(message.method)
            if (message.method === 'lost') {
              socket.terminate()
            } else {
              socket.send(JSON.stringify({ type: 'response', id: message.id, payload: 'ok' }))
            }
          }
        })
      })
      try {
        await listenFixture(server, wss, path)
        control = await RexControl.connect(path)
        if (mode === 'close' || mode === 'wrong-client') {
          control.onClosed(() => {
            throw new Error('private subscriber error')
          })
          control.onClosed(notified)
        }
        await expectLostRequest(control.call('lost', {}))
        await vi.waitFor(() => expect(resumePeer).toBeDefined())
        if (mode === 'close') {
          const pending = control.call('after', {})
          const checked = pending.catch((error: unknown) => {
            expect(error).toBeInstanceOf(RexRpcNotSent)
            expect(error).toMatchObject({ message: 'Rex control closed' })
            return error
          })
          void checked.catch(() => undefined)
          control.close()
          await vi.waitFor(
            () => {
              expect(rexControlWireBudget.usage()).toEqual({ bytes: 0, objects: 0 })
              expect(rexControlReceiveBudget.usage()).toEqual({ bytes: 0, objects: 0 })
              expect(rexPendingRpcBudget.usage()).toEqual({ bytes: 0, objects: 0 })
            },
            { timeout: 1000 }
          )
          expect(await checked).toBeInstanceOf(RexRpcNotSent)
        } else if (mode === 'guard') {
          let current = true
          const pending = control.call(
            'stale-write',
            {},
            (v) => v,
            () => current
          )
          const checked = expect(pending).rejects.toBeInstanceOf(RexRpcGuardRefusal)
          current = false
          resumePeer!.send(welcome('fixture-client', true))
          await checked
          await expect(control.call('after', {})).resolves.toBe('ok')
        } else if (mode === 'valid') {
          await expect(control.call('after', {})).resolves.toBe('ok')
        } else {
          await vi.waitFor(() => expect(control!.isClosed).toBe(true))
          await expect(control.call('after', {})).rejects.toThrow('Rex control closed')
        }
        if (mode === 'close' || mode === 'wrong-client') {
          expect(notified).toHaveBeenCalledOnce()
          expect(warn).toHaveBeenCalledExactlyOnceWith('[rex] Control close subscriber failed')
        }
        expect(connections).toBe(2)
        expect(requests).toEqual(
          mode === 'valid' || mode === 'guard' ? ['lost', 'after'] : ['lost']
        )
      } finally {
        control?.close()
        warn.mockRestore()
        await closeFixture(server, wss, dir)
      }
    }
  )
})
