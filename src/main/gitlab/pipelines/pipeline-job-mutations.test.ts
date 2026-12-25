import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_GIT_MAX_BUFFER } from '../../git/command-runner/git-exec-options'
import { getJobTrace } from './pipeline-job-mutations'

const mocks = vi.hoisted(() => ({ resolveCommand: vi.fn() }))

vi.mock('../../git/command-runner/host-routing/wsl-command-resolution', () => ({
  resolveCommand: mocks.resolveCommand,
  resolveCommandAsync: async (...args: unknown[]) => mocks.resolveCommand(...args),
  withWslPreparation: vi.fn((cmd) => cmd)
}))

const projectRef = { host: 'gitlab.com', path: 'group/project' }

// Stands in for `glab api .../trace`: a real child process printing the job log.
function printTrace(script: string): void {
  mocks.resolveCommand.mockImplementation(() => ({
    binary: process.execPath,
    command: process.execPath,
    args: ['-e', script],
    cwd: tmpdir(),
    wsl: null,
    wslMode: null
  }))
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('getJobTrace', () => {
  it('returns the tail of a job log larger than the capture limit', async () => {
    const lines = Math.ceil(DEFAULT_GIT_MAX_BUFFER / 15)
    printTrace(
      `const out=[];for(let i=0;i<${lines};i++)out.push('build step '+String(i).padStart(7,'0'));` +
        `out.push('ERROR: tests failed');process.stdout.write(out.join('\\n'))`
    )

    const result = await getJobTrace(tmpdir(), 42, undefined, null, projectRef)

    expect(result.ok).toBe(true)
    const trace = result.ok ? result.trace : ''
    const traceLines = trace.split('\n')
    expect(traceLines[0]).toBe(
      '[Earlier log output omitted: this job log is too large to load in full.]'
    )
    // The line the capture cut in half is dropped; every kept line is whole.
    expect(traceLines[1]).toMatch(/^build step \d{7}$/)
    expect(traceLines.at(-1)).toBe('ERROR: tests failed')
    expect(trace).not.toContain('build step 0000000')
  })

  it('keeps the tail of a single line longer than the capture limit', async () => {
    printTrace(
      `process.stdout.write('x'.repeat(${DEFAULT_GIT_MAX_BUFFER}) + 'ERROR: tests failed')`
    )

    const result = await getJobTrace(tmpdir(), 42, undefined, null, projectRef)

    expect(result.ok).toBe(true)
    const trace = result.ok ? result.trace : ''
    const [marker, tail] = trace.split('\n')
    expect(marker).toBe('[Earlier log output omitted: this job log is too large to load in full.]')
    expect(tail).toHaveLength(DEFAULT_GIT_MAX_BUFFER)
    expect(tail.endsWith('xERROR: tests failed')).toBe(true)
  })

  it('returns a log within the limit unchanged', async () => {
    printTrace(`process.stdout.write('line 1\\nline 2')`)

    await expect(getJobTrace(tmpdir(), 42, undefined, null, projectRef)).resolves.toEqual({
      ok: true,
      trace: 'line 1\nline 2'
    })
  })
})
