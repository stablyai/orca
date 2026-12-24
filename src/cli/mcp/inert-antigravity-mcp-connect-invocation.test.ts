import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main as runCliEntry } from '../index'
import { isInertAntigravityMcpConnectInvocation } from '../runtime/inert-antigravity-mcp-connect'

const SHARED_AGY = { ORCA_SHARED_TOOL_PROCESS_PROVIDER: 'antigravity' }
const DIRECT_ACP = { ORCA_STRUCTURED_SESSION: '1', ORCA_ACP_DIRECT_MCP_AGENT: 'antigravity' }

describe('CLI inert Antigravity MCP connect fast path', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    process.exitCode = undefined
  })

  it.each([
    {
      label: 'positional id in shared agy',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity'],
      env: SHARED_AGY,
      expected: true
    },
    {
      label: '--id flag in shared agy',
      argv: ['mcp', 'connect', '--id', 'srv-1', '--agent', 'antigravity'],
      env: SHARED_AGY,
      expected: true
    },
    {
      label: '=assignment in direct ACP',
      argv: ['mcp', 'connect', '--id=srv-1', '--agent=antigravity'],
      env: DIRECT_ACP,
      expected: true
    },
    {
      label: 'global --json allowed',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity', '--json'],
      env: SHARED_AGY,
      expected: true
    },
    {
      label: 'no antigravity environment',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity'],
      env: {},
      expected: false
    },
    {
      label: 'explicit workspace stays a real bridge',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity', '--workspace', 'repo::/w'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'outside workspace stays a real bridge',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity', '--outside-workspace'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'boolean flag with value is rejected before inert',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity', '--outside-workspace=false'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'missing server id',
      argv: ['mcp', 'connect', '--agent', 'antigravity'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'empty server id',
      argv: ['mcp', 'connect', '--id=', '--agent', 'antigravity'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'other agent',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'cursor'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'help asks for the full help path',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity', '--help'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'unknown flag is rejected by validation first',
      argv: ['mcp', 'connect', 'srv-1', '--agent', 'antigravity', '--bogus'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'positional and flag id conflict',
      argv: ['mcp', 'connect', '--id', 'srv-1', 'srv-2', '--agent', 'antigravity'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'leading flag value naming another command',
      argv: [
        '--environment',
        'status',
        '--id',
        'mcp',
        'connect',
        '--id=server',
        '--agent=antigravity'
      ],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'prefixed connect control without the first bare --id',
      argv: ['--environment', 'status', 'mcp', 'connect', '--id=server', '--agent=antigravity'],
      env: SHARED_AGY,
      expected: false
    },
    {
      label: 'literal connect with command-named values',
      argv: ['mcp', 'connect', '--id', 'status', '--agent=antigravity'],
      env: SHARED_AGY,
      expected: true
    },
    { label: 'other mcp subcommand', argv: ['mcp', 'list'], env: SHARED_AGY, expected: false }
  ])('classifies $label', ({ argv, env, expected }) => {
    expect(isInertAntigravityMcpConnectInvocation(argv, env)).toBe(expected)
  })

  it('answers an inert bridge from the dispatcher without loading the full CLI or configuring the executable', async () => {
    vi.stubEnv('ORCA_SHARED_TOOL_PROCESS_PROVIDER', 'antigravity')
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const chunks: Buffer[] = []
    const errChunks: Buffer[] = []
    stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errChunks.push(Buffer.from(args.map(String).join(' ')))
    })
    const prevStdin = Object.getOwnPropertyDescriptor(process, 'stdin')
    const prevStdout = Object.getOwnPropertyDescriptor(process, 'stdout')
    const prevStderr = Object.getOwnPropertyDescriptor(process, 'stderr')
    Object.defineProperty(process, 'stdin', { value: stdin, configurable: true })
    Object.defineProperty(process, 'stdout', { value: stdout, configurable: true })
    Object.defineProperty(process, 'stderr', { value: stderr, configurable: true })
    const configure = vi.fn()
    try {
      const run = runCliEntry(
        ['mcp', 'connect', 'srv-orca-hub', '--agent', 'antigravity'],
        process.cwd(),
        configure
      )
      stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'agy-acp', version: '1' }
          }
        })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`
      )
      const replies = await new Promise<unknown[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for MCP replies')), 5000)
        const check = (): void => {
          const lines = Buffer.concat(chunks).toString('utf8').split('\n').slice(0, -1)
          if (lines.length >= 2) {
            clearTimeout(timer)
            stdout.off('data', check)
            resolve(lines.map((line) => JSON.parse(line)))
          }
        }
        stdout.on('data', check)
        check()
      })
      stdin.end()
      await run

      expect(replies).toEqual([
        {
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'orca', version: expect.any(String) }
          }
        },
        { jsonrpc: '2.0', id: 2, result: { tools: [] } }
      ])
      expect(Buffer.concat(errChunks).toString('utf8')).toBe('')
      expect(process.exitCode).toBe(0)
      expect(configure).not.toHaveBeenCalled()
    } finally {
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
  })

  it('sends a non-inert Antigravity bridge to the full CLI path', async () => {
    vi.stubEnv('ORCA_SHARED_TOOL_PROCESS_PROVIDER', 'antigravity')
    vi.stubEnv('ANTIGRAVITY_CONVERSATION_ID', '')
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const chunks: Buffer[] = []
    const errChunks: Buffer[] = []
    stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errChunks.push(Buffer.from(args.map(String).join(' ')))
    })
    const prevStdout = Object.getOwnPropertyDescriptor(process, 'stdout')
    const prevStderr = Object.getOwnPropertyDescriptor(process, 'stderr')
    Object.defineProperty(process, 'stdout', { value: stdout, configurable: true })
    Object.defineProperty(process, 'stderr', { value: stderr, configurable: true })
    try {
      await runCliEntry(['mcp', 'list'], process.cwd())
      expect(Buffer.concat(chunks).toString('utf8')).toBe('')
      expect(Buffer.concat(errChunks).toString('utf8')).toContain('missing session id')
      expect(process.exitCode).toBe(1)
    } finally {
      errorSpy.mockRestore()
      if (prevStdout) {
        Object.defineProperty(process, 'stdout', prevStdout)
      }
      if (prevStderr) {
        Object.defineProperty(process, 'stderr', prevStderr)
      }
    }
  })
})
