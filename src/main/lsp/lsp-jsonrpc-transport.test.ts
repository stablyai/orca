import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  encodeJsonRpcMessage,
  JsonRpcFrameDecoder,
  type JsonRpcMessage
} from './lsp-jsonrpc-framing'

type FakeChildProcess = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  pid: number
}

const mocks = vi.hoisted(() => ({
  spawnProcess: vi.fn()
}))

vi.mock('@orca/process-host', () => ({
  spawnProcess: mocks.spawnProcess
}))

import { LspJsonRpcTransport, lspSpawnEnv } from './lsp-jsonrpc-transport'

describe('lspSpawnEnv', () => {
  it('sets NoDefaultCurrentDirectoryInExePath=1 only on win32 without mutating baseEnv', () => {
    const baseEnv: NodeJS.ProcessEnv = { PATH: 'C:\\tools', JAVA_HOME: 'C:\\jdk-25' }

    expect(lspSpawnEnv(baseEnv, 'linux')).toBe(baseEnv)
    expect(lspSpawnEnv(baseEnv, 'darwin')).toBe(baseEnv)

    const winEnv = lspSpawnEnv(baseEnv, 'win32')
    expect(winEnv).toEqual({
      PATH: 'C:\\tools',
      JAVA_HOME: 'C:\\jdk-25',
      NoDefaultCurrentDirectoryInExePath: '1'
    })
    expect(baseEnv.NoDefaultCurrentDirectoryInExePath).toBeUndefined()

    const overridden = lspSpawnEnv(
      { PATH: 'C:\\tools', NODEFAULTCURRENTDIRECTORYINEXEPATH: '0' },
      'win32'
    )
    expect(overridden).toEqual({
      PATH: 'C:\\tools',
      NoDefaultCurrentDirectoryInExePath: '1'
    })
  })
})

function createFakeChild(): FakeChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    pid: 4242
  })
  return child
}

describe('LspJsonRpcTransport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.spawnProcess.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends $/cancelRequest on timeout and keeps the transport alive for subsequent requests', async () => {
    const child = createFakeChild()
    mocks.spawnProcess.mockReturnValue(child)
    const sentMessages: JsonRpcMessage[] = []
    const decoder = new JsonRpcFrameDecoder()
    child.stdin.on('data', (chunk: Buffer) => {
      decoder.push(chunk, (message) => sentMessages.push(message))
    })

    const transport = new LspJsonRpcTransport({
      command: 'jdtls',
      args: [],
      cwd: '/repo',
      label: 'java',
      onRequest: () => {},
      onNotification: () => {}
    })
    transport.start()

    const timedOut = transport.request(
      'textDocument/hover',
      { position: { line: 0, character: 1 } },
      500
    )
    const timedOutAssertion = expect(timedOut).rejects.toThrow(
      'LSP request timed out: textDocument/hover'
    )
    await vi.advanceTimersByTimeAsync(500)
    await timedOutAssertion

    expect(transport.isDisposed()).toBe(false)
    expect(sentMessages).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: 1 }
    })

    const next = transport.request(
      'textDocument/hover',
      { position: { line: 1, character: 0 } },
      500
    )
    child.stdout.write(
      encodeJsonRpcMessage({
        jsonrpc: '2.0',
        id: 2,
        result: { contents: 'alive' }
      })
    )
    await expect(next).resolves.toEqual({ contents: 'alive' })
  })

  it('keeps the transport alive after a JSON-RPC error response', async () => {
    const child = createFakeChild()
    mocks.spawnProcess.mockReturnValue(child)

    const transport = new LspJsonRpcTransport({
      command: 'jdtls',
      args: [],
      cwd: '/repo',
      label: 'java',
      onRequest: () => {},
      onNotification: () => {}
    })
    transport.start()

    const failed = transport.request('textDocument/definition', {}, 500)
    child.stdout.write(
      encodeJsonRpcMessage({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32801, message: 'ContentModified' }
      })
    )
    await expect(failed).rejects.toThrow('ContentModified')
    expect(transport.isDisposed()).toBe(false)

    const next = transport.request('textDocument/definition', {}, 500)
    child.stdout.write(encodeJsonRpcMessage({ jsonrpc: '2.0', id: 2, result: [] }))
    await expect(next).resolves.toEqual([])
  })

  it('closes child stdin on dispose so batch wrappers with trailing pause receive EOF', async () => {
    const child = createFakeChild()
    mocks.spawnProcess.mockReturnValue(child)
    let stdinEnded = false
    child.stdin.on('finish', () => {
      stdinEnded = true
      child.exitCode = 0
      child.emit('exit', 0, null)
    })

    const transport = new LspJsonRpcTransport({
      command: 'jdtls.bat',
      args: [],
      cwd: '/repo',
      label: 'java',
      onRequest: () => {},
      onNotification: () => {}
    })
    transport.start()

    const disposing = transport.dispose()
    child.stdout.write(encodeJsonRpcMessage({ jsonrpc: '2.0', id: 1, result: null }))
    await disposing

    expect(stdinEnded).toBe(true)
    expect(transport.isDisposed()).toBe(true)
  })
})
