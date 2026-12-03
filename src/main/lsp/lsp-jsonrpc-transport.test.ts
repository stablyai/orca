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
  spawnProcess: vi.fn(),
  signalProcessTree: vi.fn(),
  forceTerminateProcessTree: vi.fn(),
  posixProcessGroupQuiet: vi.fn()
}))

vi.mock('@orca/process-host', () => ({
  spawnProcess: mocks.spawnProcess
}))

vi.mock('@orca/process-host/process-tree-termination', () => ({
  signalProcessTree: mocks.signalProcessTree,
  forceTerminateProcessTree: mocks.forceTerminateProcessTree,
  posixProcessGroupQuiet: mocks.posixProcessGroupQuiet
}))

import { LspJsonRpcTransport, lspSpawnEnv } from './lsp-jsonrpc-transport'
import { LspTransportExitError } from './lsp-startup-failure'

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
    mocks.signalProcessTree.mockReset().mockResolvedValue(true)
    mocks.forceTerminateProcessTree.mockReset().mockResolvedValue(true)
    mocks.posixProcessGroupQuiet.mockReset().mockResolvedValue(true)
  })

  function startTransport(child: FakeChildProcess): LspJsonRpcTransport {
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
    return transport
  }

  it('still terminates a live server after a stdin error fails the transport', async () => {
    const child = createFakeChild()
    const transport = startTransport(child)
    const pending = transport.request('textDocument/hover', {}, 5_000)
    const pendingAssertion = expect(pending).rejects.toThrow('write EPIPE')

    child.stdin.emit('error', new Error('write EPIPE'))
    await vi.advanceTimersByTimeAsync(500)
    await pendingAssertion
    expect(transport.isDisposed()).toBe(true)

    const disposing = transport.dispose()
    await vi.advanceTimersByTimeAsync(2_000)
    await disposing

    expect(mocks.signalProcessTree).toHaveBeenCalledWith(child, 'SIGTERM')
    expect(mocks.forceTerminateProcessTree).toHaveBeenCalledWith(child)
  })

  it('reports the exit instead of the stdin error when the server dies during startup', async () => {
    const child = createFakeChild()
    const transport = startTransport(child)
    const init = transport.request('initialize', {}, 5_000)

    child.stdin.emit('error', new Error('write EPIPE'))
    child.stderr.end()
    child.stdout.end()
    child.exitCode = 1
    child.emit('exit', 1, null)

    const error = await init.catch((err: unknown) => err)
    expect(error).toBeInstanceOf(LspTransportExitError)
  })

  it.skipIf(process.platform === 'win32')(
    'signals the process group when the launcher exits but descendants remain',
    async () => {
      const child = createFakeChild()
      const transport = startTransport(child)
      mocks.posixProcessGroupQuiet.mockResolvedValueOnce(false).mockResolvedValue(true)

      const disposing = transport.dispose()
      child.stdout.write(encodeJsonRpcMessage({ jsonrpc: '2.0', id: 1, result: null }))
      await vi.advanceTimersByTimeAsync(0)
      child.exitCode = 0
      child.emit('exit', 0, null)
      await vi.advanceTimersByTimeAsync(1_000)
      await disposing

      expect(mocks.posixProcessGroupQuiet).toHaveBeenCalledWith(4242)
      expect(mocks.signalProcessTree).toHaveBeenCalledWith(child, 'SIGTERM')
      expect(mocks.forceTerminateProcessTree).not.toHaveBeenCalled()
    }
  )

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

  it('captures non-protocol stdout over JVM stderr noise and preserves multibyte UTF-8 on startup exit', async () => {
    const child = createFakeChild()
    mocks.spawnProcess.mockReturnValue(child)

    const transport = new LspJsonRpcTransport({
      command: '/usr/local/bin/jdtls',
      args: [],
      cwd: '/repo',
      label: 'java',
      onRequest: () => {},
      onNotification: () => {}
    })
    transport.start()

    const init = transport.request('initialize', {}, 5_000)
    const stdoutBytes = Buffer.from(
      'An error has occurred. See the log file\n/tmp/espaço/configuration/1795949246709.log.\n',
      'utf-8'
    )
    // Split right inside the two-byte UTF-8 sequence for "ç" to verify StringDecoder handling.
    const splitAt = stdoutBytes.indexOf(0xc3) + 1
    child.stderr.write(
      'WARNING: Using incubator modules: jdk.incubator.vector\nPicked up JAVA_TOOL_OPTIONS: -Xmx1g\n'
    )
    child.stderr.end()
    child.stdout.write(stdoutBytes.subarray(0, splitAt))
    child.stdout.write(stdoutBytes.subarray(splitAt))
    child.stdout.end()
    child.exitCode = 13
    child.emit('exit', 13, null)

    const error = await init.catch((err: unknown) => err)
    expect(error).toBeInstanceOf(LspTransportExitError)
    if (error instanceof LspTransportExitError) {
      expect(error.exitCode).toBe(13)
      expect(error.lastStderrLine).toBeNull()
      expect(error.stdoutOutput).toBe(
        'An error has occurred. See the log file\n/tmp/espaço/configuration/1795949246709.log.'
      )
    }
    expect(transport.isDisposed()).toBe(true)
  })
})
