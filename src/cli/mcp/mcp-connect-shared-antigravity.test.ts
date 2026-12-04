import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { isSharedAntigravityMcpConnect } from '../runtime/session-tool-caller'

type CapturedIo = {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  readStdout: () => string
  readStderr: () => string
  restore: () => void
}

function captureProcessIo(): CapturedIo {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const outChunks: Buffer[] = []
  const errChunks: Buffer[] = []
  const consoleErrors: string[] = []
  stdout.on('data', (chunk: Buffer) => outChunks.push(chunk))
  stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))
  const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map((arg) => String(arg)).join(' '))
  })

  const prevStdin = Object.getOwnPropertyDescriptor(process, 'stdin')
  const prevStdout = Object.getOwnPropertyDescriptor(process, 'stdout')
  const prevStderr = Object.getOwnPropertyDescriptor(process, 'stderr')
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true })
  Object.defineProperty(process, 'stdout', { value: stdout, configurable: true })
  Object.defineProperty(process, 'stderr', { value: stderr, configurable: true })

  return {
    stdin,
    stdout,
    stderr,
    readStdout: () => Buffer.concat(outChunks).toString('utf8'),
    readStderr: () => [...consoleErrors, Buffer.concat(errChunks).toString('utf8')].join(''),
    restore: () => {
      errorSpy.mockRestore()
      if (prevStdin) {
        Object.defineProperty(process, 'stdin', prevStdin)
      }
      if (prevStdout) {
        Object.defineProperty(process, 'stdout', prevStdout)
      }
      if (prevStderr) {
        Object.defineProperty(process, 'stderr', prevStderr)
      }
    }
  }
}

function parseJsonLines(text: string): unknown[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
}

describe('shared Antigravity orca mcp connect boundary', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    process.exitCode = undefined
  })

  it.each([
    { label: 'without ANTIGRAVITY_CONVERSATION_ID', extraEnv: {} },
    {
      label: 'even when ANTIGRAVITY_CONVERSATION_ID is present at startup',
      extraEnv: { ANTIGRAVITY_CONVERSATION_ID: 'conv-first-chat' }
    }
  ])(
    'serves an inert no-tools MCP responder before caller adoption ($label)',
    async ({ extraEnv }) => {
      vi.stubEnv('ORCA_SHARED_TOOL_PROCESS_PROVIDER', 'antigravity')
      for (const [key, value] of Object.entries(extraEnv)) {
        vi.stubEnv(key, value)
      }
      const io = captureProcessIo()
      const configure = vi.fn()
      try {
        const run = runCliMain(
          ['mcp', 'connect', 'srv-orca-hub', '--agent', 'antigravity'],
          process.cwd(),
          configure
        )
        const waitForReplies = async (count: number): Promise<unknown[]> => {
          for (let attempt = 0; attempt < 200; attempt += 1) {
            const replies = parseJsonLines(io.readStdout())
            if (replies.length >= count) {
              return replies
            }
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
          throw new Error(`Timed out waiting for ${count} replies; got: ${io.readStdout()}`)
        }

        io.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-11-25',
              capabilities: {},
              clientInfo: { name: 'agy-acp', version: '1.5.24' }
            }
          })}\n`
        )
        io.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`)
        io.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'context_status', arguments: {} }
          })}\n`
        )

        const replies = await waitForReplies(3)
        io.stdin.end()
        await run

        expect(replies[0]).toMatchObject({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'orca' }
          }
        })
        expect(replies[1]).toEqual({ jsonrpc: '2.0', id: 2, result: { tools: [] } })
        expect(replies[2]).toEqual({
          jsonrpc: '2.0',
          id: 3,
          error: { code: -32601, message: 'Method not found' }
        })
        expect(io.readStderr()).toBe('')
        expect(process.exitCode).toBe(0)
        expect(configure).not.toHaveBeenCalled()
      } finally {
        io.restore()
      }
    }
  )

  it('still fails closed on non-connect commands, other agents, and missing server id under shared Antigravity', async () => {
    vi.stubEnv('ORCA_SHARED_TOOL_PROCESS_PROVIDER', 'antigravity')
    vi.stubEnv('ANTIGRAVITY_CONVERSATION_ID', '')

    for (const argv of [
      ['mcp', 'list'],
      ['mcp', 'connect', 'srv-1', '--agent', 'cursor'],
      ['mcp', 'connect', '--agent', 'antigravity']
    ]) {
      process.exitCode = undefined
      const io = captureProcessIo()
      try {
        await runCliMain(argv, process.cwd())
        expect(io.readStdout()).toBe('')
        expect(io.readStderr()).toContain('missing session id')
        expect(process.exitCode).toBe(1)
      } finally {
        io.restore()
      }
    }
  })

  it('keeps terminal agy invocations outside shared Antigravity untouched', () => {
    const flags = new Map<string, string | boolean>([
      ['id', 'srv-1'],
      ['agent', 'antigravity']
    ])
    expect(isSharedAntigravityMcpConnect(['mcp', 'connect'], flags, {})).toBe(false)
    expect(
      isSharedAntigravityMcpConnect(['mcp', 'connect'], flags, {
        ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity'
      })
    ).toBe(true)
  })
})
