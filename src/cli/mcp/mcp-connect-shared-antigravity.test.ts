import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { isInertAntigravityMcpConnect } from '../runtime/session-tool-caller'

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

describe('shared Antigravity orca mcp connect boundary', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    process.exitCode = undefined
  })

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

  it('silences synced bridges only inside Antigravity ACP and leaves terminal or nested agy untouched', () => {
    const flags = new Map<string, string | boolean>([
      ['id', 'srv-1'],
      ['agent', 'antigravity']
    ])
    expect(isInertAntigravityMcpConnect(['mcp', 'connect'], flags, {})).toBe(false)
    expect(
      isInertAntigravityMcpConnect(['mcp', 'connect'], flags, {
        ORCA_ACP_DIRECT_MCP_AGENT: 'antigravity'
      })
    ).toBe(false)
    expect(
      isInertAntigravityMcpConnect(['mcp', 'connect'], flags, {
        ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity'
      })
    ).toBe(true)
    expect(
      isInertAntigravityMcpConnect(['mcp', 'connect'], flags, {
        ORCA_STRUCTURED_SESSION: '1',
        ORCA_ACP_DIRECT_MCP_AGENT: 'antigravity'
      })
    ).toBe(true)
    expect(
      isInertAntigravityMcpConnect(
        ['mcp', 'connect'],
        new Map<string, string | boolean>([
          ['id', 'srv-1'],
          ['agent', 'antigravity'],
          ['workspace', 'repo::/work']
        ]),
        {
          ORCA_STRUCTURED_SESSION: '1',
          ORCA_ACP_DIRECT_MCP_AGENT: 'antigravity'
        }
      )
    ).toBe(false)
  })
})
