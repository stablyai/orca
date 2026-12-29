import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OwnAgentCli } from './agent-cli-own-install'

const spawnProcessMock = vi.hoisted(() => vi.fn())

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return { ...actual, spawnProcess: spawnProcessMock }
})

import { manualUpdateResult } from './agent-cli-updater-output'
import { runAgentCliUpdater, type UpdaterRun } from './agent-cli-updater-process'

const CLI: OwnAgentCli = {
  program: '/opt/homebrew/bin/omp',
  realPath: '/opt/homebrew/bin/omp',
  env: {},
  command: 'omp',
  version: { prefixArgs: [], env: {} }
}

function mockUpdaterRun(
  writes: readonly { stream: 'stdout' | 'stderr'; chunk: string }[],
  exitCode = 1
): Promise<UpdaterRun> {
  spawnProcessMock.mockImplementationOnce(() => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      pid: 1234,
      stdin,
      stdout,
      stderr,
      kill: () => true
    })
    queueMicrotask(() => {
      for (const entry of writes) {
        const target = entry.stream === 'stdout' ? stdout : stderr
        target.write(entry.chunk)
      }
      stdout.end()
      stderr.end()
      child.emit('exit', exitCode, null)
      child.emit('close', exitCode, null)
    })
    return child
  })
  return runAgentCliUpdater({
    program: CLI.program,
    args: ['update'],
    cwd: '/',
    env: {},
    valid: () => true,
    onStart: () => {}
  })
}

afterEach(() => {
  spawnProcessMock.mockReset()
})

describe('agent CLI updater output ordering', () => {
  it('preserves interleaved stdout/stderr order while keeping separate streams', async () => {
    const run = await mockUpdaterRun([
      { stream: 'stdout', chunk: '==> Fetching omp\n' },
      { stream: 'stderr', chunk: 'Warning: outdated CLT\n' },
      { stream: 'stdout', chunk: '==> Upgrading omp\n' },
      { stream: 'stderr', chunk: 'Error: CLT does not support macOS 27.\n' }
    ])

    expect(run.stdout).toBe('==> Fetching omp\n==> Upgrading omp\n')
    expect(run.stderr).toBe('Warning: outdated CLT\nError: CLT does not support macOS 27.\n')
    expect(run.output).toBe(
      [
        '==> Fetching omp',
        'Warning: outdated CLT',
        '==> Upgrading omp',
        'Error: CLT does not support macOS 27.',
        ''
      ].join('\n')
    )

    const result = await manualUpdateResult('omp', CLI, '19.5.1', '19.8.11', run, 'omp update', {})

    expect(result).toEqual({
      ok: false,
      command: 'omp update',
      latestVersion: '19.8.11',
      output: [
        '==> Fetching omp',
        'Warning: outdated CLT',
        '==> Upgrading omp',
        'Error: CLT does not support macOS 27.',
        '',
        'Orca reads OMP 19.5.1 from /opt/homebrew/bin/omp; the latest release is 19.8.11.'
      ].join('\n')
    })
  })

  it('retains the 64 KiB tail across streams so late errors survive verbose stdout', async () => {
    const staleStderrLine = `Warning: stale stderr ${'s'.repeat(57)}\n`
    const stdoutLine = `${'x'.repeat(79)}\n`
    const writes: { stream: 'stdout' | 'stderr'; chunk: string }[] = []
    for (let i = 0; i < 50; i += 1) {
      writes.push({ stream: 'stderr', chunk: staleStderrLine })
    }
    for (let i = 0; i < 819; i += 1) {
      writes.push({ stream: 'stdout', chunk: stdoutLine })
    }
    writes.push({ stream: 'stderr', chunk: 'Error: final failure reason\n' })

    const run = await mockUpdaterRun(writes)

    expect(run.stdoutTruncated).toBe(false)
    expect(run.stderrTruncated).toBe(false)
    expect(run.outputTruncated).toBe(true)
    expect(Buffer.byteLength(run.stdout, 'utf8')).toBe(65_520)
    expect(Buffer.byteLength(run.stderr, 'utf8')).toBe(4_028)
    const combinedOutput = run.output ?? ''
    expect(Buffer.byteLength(combinedOutput, 'utf8')).toBe(64 * 1024)
    expect(combinedOutput).not.toContain('Warning: stale stderr')
    expect(combinedOutput.endsWith(`${stdoutLine}Error: final failure reason\n`)).toBe(true)

    const result = await manualUpdateResult('omp', CLI, '19.5.1', '19.8.11', run, 'omp update', {})

    expect(result.ok).toBe(false)
    const rendered = result.ok ? '' : result.output
    expect(rendered).not.toContain('Warning: stale stderr')
    expect(rendered).toContain(
      [
        'Error: final failure reason',
        '',
        'Orca reads OMP 19.5.1 from /opt/homebrew/bin/omp; the latest release is 19.8.11.'
      ].join('\n')
    )
  })
})
