import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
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

const waitForFile = (path: string) =>
  vi.waitFor(() => expect(existsSync(path)).toBe(true), { timeout: 5_000 })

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

  it('handles oversized lines without buffering whole sessions', () => {
    const exchange = new DroidCompactionExchange('session-1')
    expect(
      exchange.readOversizedLine('{"jsonrpc":"2.0","type":"notification","params":{"big":')
    ).toBe(undefined)
    const loaded = exchange.readOversizedLine(
      '{"jsonrpc":"2.0","type":"response","id":"load","result":{"session":['
    )
    expect(loaded && 'write' in loaded && JSON.parse(loaded.write)).toMatchObject({
      id: 'compact',
      method: 'droid.compact_session'
    })
    expect(
      exchange.readOversizedLine('{"jsonrpc":"2.0","type":"response","id":"compact","result":{')
    ).toEqual({ failed: 'Droid returned a response too large to read while compacting' })
  })
})

describe('compactDroidSession', () => {
  it('runs load-then-compact over real stdio even when load_session exceeds the 256 KiB line cap', async () => {
    const script = [
      'const rl = require("node:readline").createInterface({ input: process.stdin });',
      'if (!process.argv.includes("stream-jsonrpc")) process.exit(2);',
      'let loaded = false;',
      'rl.on("line", (line) => {',
      '  const m = JSON.parse(line);',
      '  if (m.method === "droid.load_session" && m.params.sessionId === "session-1") { loaded = true; process.stdout.write(JSON.stringify({ jsonrpc: "2.0", type: "response", id: m.id, result: { session: "x".repeat(512 * 1024) } }) + "\\n"); }',
      '  else if (m.method === "droid.compact_session" && loaded) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", type: "response", id: m.id, result: { newSessionId: "session-1", removedCount: 4 } }) + "\\n");',
      '});'
    ].join('\n')
    await expect(runWithScript(script, new AbortController().signal)).resolves.toBeUndefined()
  })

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

  it('aborts a hanging helper cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'droid-compact-abort-'))
    try {
      const aborting = new AbortController()
      const readyFile = join(dir, 'ready')
      const pending = runWithScript(
        `require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, '1'); setInterval(() => {}, 1000);`,
        aborting.signal
      )
      await waitForFile(readyFile)
      aborting.abort(new Error('stopped'))
      await expect(pending).rejects.toThrow('stopped')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('resolves cleanly when Stop arrives during close after compact already answered', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'droid-compact-late-stop-'))
    try {
      const stopDuringClose = new AbortController()
      const closingFile = join(dir, 'closing')
      const releaseFile = join(dir, 'go')
      const script = [
        'const fs = require("node:fs");',
        'const rl = require("node:readline").createInterface({ input: process.stdin });',
        'rl.on("line", (line) => {',
        '  const m = JSON.parse(line);',
        '  if (m.method === "droid.load_session") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", type: "response", id: m.id, result: {} }) + "\\n");',
        '  else if (m.method === "droid.compact_session") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", type: "response", id: m.id, result: { newSessionId: "session-1", removedCount: 2 } }) + "\\n");',
        '});',
        `process.stdin.on("end", () => { fs.writeFileSync(${JSON.stringify(closingFile)}, "1"); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(releaseFile)})) { clearInterval(t); process.exit(0); } }, 10); });`
      ].join('\n')
      const completing = runWithScript(script, stopDuringClose.signal)
      await waitForFile(closingFile)
      stopDuringClose.abort(new Error('late stop'))
      await writeFile(releaseFile, '1')
      await expect(completing).resolves.toBeUndefined()
      expect(stopDuringClose.signal.aborted).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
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
