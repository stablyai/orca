import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import {
  setWindowsDiscovery,
  type WindowsDiscovery
} from '../../worker-thread-child-process/windows-discovery'

const { runProcessMock, resolveCommandMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>(),
  resolveCommandMock: vi.fn<() => Promise<string | null>>()
}))

vi.mock('@orca/process-host', () => ({
  runProcess: runProcessMock
}))

vi.mock('../../command-path/command-path-resolver', () => ({
  resolveCommandOnLocalPath: resolveCommandMock
}))

import { detectOpenCodeCredentialBackend } from './opencode-credential-backend'

function okResult(stdout: string): ProcessResult {
  return {
    code: 0,
    signal: null,
    stdout,
    stderr: '',
    timedOut: false,
    outputTruncated: false
  }
}

describe('detectOpenCodeCredentialBackend', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'orca-opencode-cred-'))
    runProcessMock.mockReset()
    resolveCommandMock.mockReset()
    setWindowsDiscovery(undefined)
  })

  afterEach(async () => {
    setWindowsDiscovery(undefined)
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('uses windowsDiscovery.runVersion with limitFromStart when Windows discovery is installed', async () => {
    const fakeCli = path.join(root, 'opencode.exe')
    await writeFile(fakeCli, 'stub')
    resolveCommandMock.mockResolvedValueOnce(fakeCli)

    const runVersion = vi
      .fn<WindowsDiscovery['runVersion']>()
      .mockResolvedValue(okResult('2.4.1\n'))
    setWindowsDiscovery({
      abandoned: () => false,
      runVersion,
      spawnShell: vi.fn(),
      query: vi.fn()
    })

    const detected = await detectOpenCodeCredentialBackend({ TEST_CASE: 'win-worker' }, root)

    expect(detected).toEqual({ backend: 'v2', source: 'enabled-cli' })
    expect(runProcessMock).not.toHaveBeenCalled()
    expect(runVersion).toHaveBeenCalledTimes(1)
    expect(runVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        program: fakeCli,
        args: ['--version'],
        cwd: root,
        timeoutMs: 5_000,
        maxOutputBytes: 1_024
      }),
      { limitFromStart: true }
    )
  })

  it('falls back to runProcess when windowsDiscovery is absent', async () => {
    const fakeCli = path.join(root, 'opencode-fallback')
    await writeFile(fakeCli, 'stub')
    resolveCommandMock.mockResolvedValueOnce(fakeCli)
    runProcessMock.mockResolvedValue(okResult('1.9.0\n'))

    const detected = await detectOpenCodeCredentialBackend({ TEST_CASE: 'fallback' }, root)

    expect(detected).toEqual({ backend: 'v1', source: 'enabled-cli' })
    expect(runProcessMock).toHaveBeenCalledTimes(1)
  })
})
