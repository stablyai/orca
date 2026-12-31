import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import {
  setWindowsDiscovery,
  type WindowsDiscovery
} from '../../worker-thread-child-process/windows-discovery'

const { runProcessMock } = vi.hoisted(() => ({
  runProcessMock: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>()
}))

vi.mock('@orca/process-host', () => ({
  runProcess: runProcessMock
}))

import { probeOpenCodeCliVersion } from './opencode-cli-version'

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

describe('probeOpenCodeCliVersion', () => {
  beforeEach(() => {
    runProcessMock.mockReset()
    setWindowsDiscovery(undefined)
  })

  afterEach(() => {
    setWindowsDiscovery(undefined)
  })

  it('uses windowsDiscovery.runVersion with limitFromStart when Windows discovery is installed', async () => {
    const runVersion = vi
      .fn<WindowsDiscovery['runVersion']>()
      .mockResolvedValue(okResult('2.3.0\n'))
    setWindowsDiscovery({
      abandoned: () => false,
      runVersion,
      spawnShell: vi.fn(),
      query: vi.fn()
    })

    const executablePath = path.join('C:', 'tools', 'opencode-worker-test', 'opencode.exe')
    const capabilities = await probeOpenCodeCliVersion({
      executablePath,
      env: { TEST_CASE: 'cli-win-worker' },
      cwd: path.join('C:', 'work')
    })

    expect(capabilities.pluginApi).not.toBe('unknown')
    expect(runProcessMock).not.toHaveBeenCalled()
    expect(runVersion).toHaveBeenCalledTimes(1)
    expect(runVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        program: executablePath,
        args: ['--version'],
        cwd: path.join('C:', 'work'),
        timeoutMs: 5_000,
        maxOutputBytes: 4_096
      }),
      { limitFromStart: true }
    )
  })

  it('falls back to runProcess when windowsDiscovery is absent and preserves options.execute', async () => {
    runProcessMock.mockResolvedValue(okResult('1.4.0\n'))

    const fallbackCaps = await probeOpenCodeCliVersion({
      executablePath: path.join('C:', 'tools', 'opencode-fallback-test', 'opencode'),
      env: { TEST_CASE: 'cli-fallback' }
    })
    expect(fallbackCaps.pluginApi).not.toBe('unknown')
    expect(runProcessMock).toHaveBeenCalledTimes(1)

    const runVersion = vi.fn<WindowsDiscovery['runVersion']>()
    setWindowsDiscovery({
      abandoned: () => false,
      runVersion,
      spawnShell: vi.fn(),
      query: vi.fn()
    })
    const execute = vi.fn().mockResolvedValue({ code: 0, timedOut: false, stdout: '2.1.0\n' })

    const callbackCaps = await probeOpenCodeCliVersion({
      executablePath: path.join('C:', 'tools', 'opencode-callback-test', 'opencode'),
      env: { TEST_CASE: 'cli-callback' },
      execute
    })
    expect(callbackCaps.pluginApi).not.toBe('unknown')
    expect(execute).toHaveBeenCalledTimes(1)
    expect(runVersion).not.toHaveBeenCalled()
  })
})
