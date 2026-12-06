import { createHash, createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createFencedMailboxAdapter, type FencedMailboxBackend } from './fenced-mailbox-adapter'

it.skipIf(process.platform === 'win32')(
  'authenticates signed requests over a real private Unix socket and rejects stale targets',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-adapter-'))
    const path = join(directory, 'mail.sock')
    const key = randomBytes(32)
    const actor = { issuer: 'test-issuer', subject: 'alfredo-test' }
    const allowed = new Set(['dispatch', 'dispatch_second'])
    let generation = 1
    let enqueued = 0
    let now = 1000
    const backend: FencedMailboxBackend = {
      currentRecipient: (ids) => ({
        ...ids,
        paneKey: 'pane',
        processIncarnation: 'incarnation',
        launchTokenHash: 'hash',
        runGeneration: 1,
        dispatchGeneration: generation
      }),
      enqueue: ({ recipient }) => {
        if (recipient.dispatchGeneration !== generation) {
          return { state: 'target_changed' }
        }
        enqueued++
        return { state: 'queued', messageId: 'test-message' }
      }
    }
    const adapter = createFencedMailboxAdapter({
      backend,
      key,
      actor,
      canDelegate: ({ dispatchId }) => allowed.has(dispatchId),
      now: () => now
    })
    const target = adapter.publishTarget({ runId: 'run', dispatchId: 'dispatch', handle: 'worker' })
    const second = adapter.publishTarget({
      runId: 'run_second',
      dispatchId: 'dispatch_second',
      handle: 'worker_second'
    })
    expect(second).toMatch(/^[a-f0-9]{32}$/)
    expect(second).not.toBe(target)
    expect(
      adapter.publishTarget({ runId: 'run', dispatchId: 'dispatch_third', handle: 'worker_third' })
    ).toBeUndefined()
    const server = adapter.listen(path)
    function command(
      message = 'Unicode: проверка\nsecond line',
      dispatchId?: string,
      targetRef = target
    ) {
      const operation = 'a'.repeat(32)
      const expires = now + 5
      const digest = createHash('sha256').update(message).digest('hex')
      const proof = createHmac('sha256', key)
        .update(
          [
            dispatchId ? 'orca-mailbox-dispatch-send-v2' : 'orca-mailbox-send-v2',
            actor.issuer,
            actor.subject,
            operation,
            targetRef,
            String(expires),
            digest,
            ...(dispatchId ? [dispatchId] : [])
          ].join('\0')
        )
        .digest('hex')
      return {
        version: 2,
        type: 'send',
        actor,
        operation,
        target: targetRef,
        message,
        expires,
        proof,
        ...(dispatchId ? { dispatch_id: dispatchId } : {})
      }
    }
    async function exchange(
      request: Record<string, unknown> | string,
      describe = true
    ): Promise<string> {
      const socket = createConnection(path)
      let response = ''
      let sent = !describe
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        if (!sent) {
          expect(JSON.parse(chunk.toString()).type).toBe('capabilities')
          sent = true
          socket.write(typeof request === 'string' ? request : `${JSON.stringify(request)}\n`)
        } else {
          response += chunk.toString()
        }
      })
      await once(socket, 'connect')
      socket.write(describe ? '{"version":2,"type":"describe"}\n' : `${JSON.stringify(request)}\n`)
      await once(socket, 'close')
      return response
    }
    try {
      await once(server, 'listening')
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(await exchange(command(), false)).toBe('')
      expect(await exchange({ ...command(), proof: '0'.repeat(64) })).toBe('')
      expect(await exchange({ ...command(), actor: { ...actor, subject: 'other' } })).toBe('')
      expect(await exchange({ ...command(), expires: 999 })).toBe('')
      expect(await exchange(command('bad\u0000body'))).toBe('')
      expect(await exchange({ ...command(), extra: true })).toBe('')
      expect(await exchange('x'.repeat(32769))).toBe('')
      expect(await exchange({ ...command(undefined, 'other'), dispatch_id: 'dispatch' })).toBe('')
      expect(JSON.parse(await exchange(command(undefined, 'other')))).toMatchObject({
        state: 'target_changed',
        dispatch_id: 'other'
      })
      expect(enqueued).toBe(0)
      expect(JSON.parse(await exchange(command(undefined, 'dispatch')))).toMatchObject({
        state: 'queued',
        dispatch_id: 'dispatch',
        message_id: 'test-message',
        actor
      })
      expect(enqueued).toBe(1)
      expect(
        JSON.parse(await exchange(command(undefined, 'dispatch_second', second)))
      ).toMatchObject({
        state: 'queued',
        dispatch_id: 'dispatch_second'
      })
      allowed.delete('dispatch_second')
      expect(await exchange(command(undefined, 'dispatch_second', second))).toBe('')
      generation++
      expect(JSON.parse(await exchange(command())).state).toBe('target_changed')
      expect(
        adapter.publishTarget({ runId: 'run', dispatchId: 'dispatch', handle: 'worker' })
      ).not.toBe(target)
      allowed.delete('dispatch')
      expect(await exchange(command())).toBe('')
      allowed.add('dispatch')
      now += 121
      expect(JSON.parse(await exchange(command())).state).toBe('target_changed')
      expect(enqueued).toBe(2)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
it.skipIf(process.platform === 'win32')(
  'refuses weak signing keys, invalid actors and nonprivate socket paths',
  () => {
    const backend: FencedMailboxBackend = {
      currentRecipient: () => undefined,
      enqueue: () => ({ state: 'target_changed' })
    }
    const options = {
      backend,
      key: randomBytes(32),
      actor: { issuer: 'test', subject: 'test' },
      canDelegate: () => true
    }
    expect(() => createFencedMailboxAdapter({ ...options, key: Buffer.alloc(31) })).toThrow()
    expect(() =>
      createFencedMailboxAdapter({
        ...options,
        actor: { issuer: 'bad\u0000issuer', subject: 'test' }
      })
    ).toThrow()
    const adapter = createFencedMailboxAdapter(options)
    expect(() => adapter.listen('relative.sock')).toThrow()
    const directory = mkdtempSync(join(tmpdir(), 'orca-nonprivate-'))
    try {
      chmodSync(directory, 0o755)
      expect(() => adapter.listen(join(directory, 'mail.sock'))).toThrow()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
