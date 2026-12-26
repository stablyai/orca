import { describe, expect, it } from 'vitest'
import { AcpCompactionExitUnprovenError } from '../acp/transport/acp-errors'
import {
  AcpRetiringCompactions,
  AcpSideChannelCompaction
} from '../acp/turns/acp-side-channel-compaction'
import { compactDroidSession, DroidCompactionExchange } from './droid-session-compaction'

const response = (id: string, body: Record<string, unknown>) => ({
  jsonrpc: '2.0',
  type: 'response',
  id,
  ...body
})

const runWithScript = (script: string, signal: AbortSignal) =>
  compactDroidSession({
    launch: {
      command: process.execPath,
      prefixArgs: ['-e', script, '--'],
      env: {},
      envToDelete: []
    },
    cwd: process.cwd(),
    sessionId: 'session-1',
    signal
  })

describe('DroidCompactionExchange', () => {
  it('enforces load-before-compact ordering, rejects errors/moved sessions, and redacts RPC secrets', () => {
    const exchange = new DroidCompactionExchange('session-1')
    expect(JSON.parse(exchange.open())).toMatchObject({
      method: 'droid.load_session',
      params: { sessionId: 'session-1' }
    })
    expect(
      exchange.readMessage({ type: 'notification', method: 'droid.session_notification' })
    ).toBe(undefined)
    expect(
      exchange.readMessage(response('compact', { result: { newSessionId: 'session-1' } }))
    ).toBe(undefined)
    const loaded = exchange.readMessage(response('load', { result: { session: {} } }))
    expect(loaded && 'write' in loaded && JSON.parse(loaded.write)).toMatchObject({
      id: 'compact',
      method: 'droid.compact_session'
    })
    expect(
      exchange.readMessage(
        response('compact', { result: { newSessionId: 'session-1', removedCount: 10 } })
      )
    ).toEqual({ done: { removedCount: 10 } })
    expect(exchange.readMessage(response('load', { result: {} }))).toBe(undefined)

    const secret = 'sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
    const failedLoad = new DroidCompactionExchange('session-1')
    const err = failedLoad.readMessage(
      response('load', { error: { code: -32603, message: `Authorization: Bearer ${secret}` } })
    )
    expect(err && 'failed' in err ? err.failed : '').toContain('Droid could not open')
    expect(err && 'failed' in err ? err.failed : '').not.toContain(secret)
    expect(
      failedLoad.readMessage(response('compact', { result: { newSessionId: 'session-1' } }))
    ).toBe(undefined)

    const moved = new DroidCompactionExchange('session-1')
    expect(moved.readMessage(response('load', { result: {} }))).toHaveProperty('write')
    expect(
      moved.readMessage(response('compact', { result: { newSessionId: 'session-2' } }))
    ).toEqual({ failed: 'Droid moved the compacted chat to another session' })
  })
})

describe('compactDroidSession', () => {
  it('redacts credentials from helper stderr before reporting exit failure', async () => {
    const secret = 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const error = await runWithScript(
      `process.stderr.write('Authorization: Bearer ${secret}\\n'); process.exit(1);`,
      new AbortController().signal
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    if (!(error instanceof Error)) {
      throw new Error('expected Error')
    }
    expect(error.message).toContain('exited 1')
    expect(error.message).not.toContain(secret)
  })
})

describe('AcpRetiringCompactions', () => {
  it('keeps an unproven helper sticky until a retry proves exit and clears controller before settle', async () => {
    let retries = 0
    const compaction = new AcpSideChannelCompaction()
    const retiring = new AcpRetiringCompactions()
    const run = compaction.start(async () => {
      throw new AcpCompactionExitUnprovenError('helper still running', {
        retryClose: async () => ++retries >= 2
      })
    })!
    await expect(run()).rejects.toThrow('helper still running')
    expect(compaction.abort()).toBe(false)
    expect(compaction.needsClose()).toBe(true)

    retiring.track('sess-1', compaction)
    expect(retiring.has('sess-1')).toBe(true)
    await expect(retiring.drain('sess-1')).resolves.toBe(false)
    expect(retiring.has('sess-1')).toBe(true)
    await expect(retiring.drain('sess-1')).resolves.toBe(true)
    expect(retiring.has('sess-1')).toBe(false)
    expect(compaction.needsClose()).toBe(false)
  })
})
