import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../provider-process/managed-provider-process'
import { JsonlRpcAgentConnection, JsonlRpcAgentExitError } from './agent-connection'
import { JsonlRpcPeer, type JsonlRpcRecord } from './peer'

function fakeManagedProcess() {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = new PassThrough()
  const exitState: { code: number | null; signal: NodeJS.Signals | null } = {
    code: null,
    signal: null
  }
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdin,
    pid: 9191,
    killed: false,
    get exitCode() {
      return exitState.code
    },
    get signalCode() {
      return exitState.signal
    },
    kill: () => true
  })
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  let observed: ProviderProcessExit | null = null
  const exit = (code: number | null = 1, signal: NodeJS.Signals | null = null): void => {
    if (observed) {
      return
    }
    observed = { code, signal, processless: false }
    exitState.code = code
    exitState.signal = signal
    stdout.end()
    stderr.end()
    for (const listener of listeners) {
      listener(observed)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests JsonlRpcAgentConnection with an injected ManagedProviderProcess.
  const managed = {
    child,
    supervised: true,
    processless: false,
    get rootVerdict() {
      return observed ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return observed !== null
    },
    lastCloseResult: null,
    get exitStatus() {
      return observed
    },
    exitPromise: Promise.resolve(),
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => 'helper died',
    onExit: (listener: (exit: ProviderProcessExit) => void) => {
      if (observed) {
        listener(observed)
      } else {
        listeners.add(listener)
      }
    },
    terminateTree: async () => 'exited',
    close: async () => {
      exit(0, null)
      return { root: 'exited', tree: 'exited' }
    },
    closeWriter: async () => ({ root: 'exited', tree: 'exited' })
  } as unknown as ManagedProviderProcess
  return { managed, stdout, stdin, exit }
}

function parseId(line: string): string {
  const parsed: { id: string } = JSON.parse(line)
  return parsed.id
}

describe('JsonlRpcPeer generation-prefixed ids and ManagedProviderProcess connection', () => {
  it('prefixes request ids per peer and drops replayed responses from another peer', async () => {
    const out1 = new PassThrough()
    const written1: string[] = []
    out1.on('data', (chunk: Buffer) => written1.push(chunk.toString('utf8')))
    const peer1 = new JsonlRpcPeer(new PassThrough(), out1)
    const p1 = peer1.request('get_state')
    void p1.catch(() => {})
    await vi.waitFor(() => expect(written1.join('').trim().length).toBeGreaterThan(0))
    const sent1Id = parseId(written1.join('').trim())
    expect(sent1Id).toMatch(/^orca-[0-9a-f]{12}-1$/)

    const in2 = new PassThrough()
    const out2 = new PassThrough()
    const written2: string[] = []
    out2.on('data', (chunk: Buffer) => written2.push(chunk.toString('utf8')))
    const records2: JsonlRpcRecord[] = []
    const peer2 = new JsonlRpcPeer(
      in2,
      out2,
      { onRecord: (r) => records2.push(r) },
      { maxLineBytes: 512 }
    )
    const p2 = peer2.request('get_state')
    const opt2 = peer2.request('get_models', {}, { oversizedReply: 'reject' })
    await vi.waitFor(() => expect(written2.join('').trim().split('\n')).toHaveLength(2))
    const [req2Id, optReq2Id] = written2.join('').trim().split('\n').map(parseId)
    expect(req2Id).toMatch(/^orca-[0-9a-f]{12}-1$/)
    expect(req2Id).not.toBe(sent1Id)
    expect(optReq2Id).toMatch(/^orca-optional-[0-9a-f]{12}-1$/)

    // Replayed reply carrying peer1's prefix is dropped and never resolves peer2 or reaches onRecord.
    in2.write(
      `${JSON.stringify({
        id: sent1Id,
        type: 'response',
        command: 'get_state',
        success: true,
        data: { stale: true }
      })}\n`
    )
    // Replayed oversized optional and non-optional replies from peer1 are dropped without closing peer2.
    const peer1Prefix = sent1Id.slice('orca-'.length, sent1Id.lastIndexOf('-'))
    in2.write(
      `{"id":"orca-optional-${peer1Prefix}-1","type":"response","data":"${'x'.repeat(600)}"}\n`
    )
    in2.write(`{"id":"orca-${peer1Prefix}-2","type":"response","data":"${'x'.repeat(600)}"}\n`)
    // Oversized optional reply carrying peer2's own prefix rejects only that request; stream stays open.
    in2.write(`{"id":"${optReq2Id}","type":"response","data":"${'x'.repeat(600)}"}\n`)
    await expect(opt2).rejects.toThrow(/exceeded 512 bytes/)
    expect(peer2.closed).toBe(false)

    // Peer2's own response resolves cleanly; stale replay was never emitted to onRecord.
    in2.write(
      `${JSON.stringify({
        id: req2Id,
        type: 'response',
        command: 'get_state',
        success: true,
        data: { fresh: true }
      })}\n`
    )
    expect(await p2).toEqual({ fresh: true })
    expect(records2).toEqual([])
    peer1.close()
    peer2.close()
  })

  it('accepts a ready ManagedProviderProcess and settles pending calls cleanly on mid-operation death', async () => {
    const { managed, stdout, stdin, exit } = fakeManagedProcess()
    const written: string[] = []
    stdin.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')))
    let exitedError: Error | null = null
    const connection = new JsonlRpcAgentConnection(managed, {
      onExit: (error) => {
        exitedError = error
      }
    })
    expect(connection.pid).toBe(9191)

    const liveCall = connection.request('get_state')
    await vi.waitFor(() => expect(written.join('').trim().length).toBeGreaterThan(0))
    const reqId = parseId(written.join('').trim())
    stdout.write(
      `${JSON.stringify({
        id: reqId,
        type: 'response',
        command: 'get_state',
        success: true,
        data: { ok: true }
      })}\n`
    )
    expect(await liveCall).toEqual({ ok: true })

    // Mid-operation helper death rejects in-flight request with exit error and closes cleanly.
    const inFlight = connection.request('get_state')
    exit(137, null)
    await expect(inFlight).rejects.toBeInstanceOf(JsonlRpcAgentExitError)
    expect(exitedError).toBeInstanceOf(JsonlRpcAgentExitError)
    expect(connection.closed).toBe(true)
    expect(connection.rootVerdict).toBe('exited')
  })
})
