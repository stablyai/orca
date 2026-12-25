import { beforeEach, describe, expect, it, vi } from 'vitest'

const { runPortScanCommandMock, runPsInProcessMock } = vi.hoisted(() => ({
  runPortScanCommandMock: vi.fn(),
  runPsInProcessMock: vi.fn()
}))

vi.mock('./port-scan-command-client', () => ({
  runPortScanCommand: runPortScanCommandMock
}))

vi.mock('../../shared/process-observation/darwin/libproc-process-table', () => ({
  runPsInProcess: runPsInProcessMock
}))

import { loadDarwinProcessMetadata } from './darwin-process-metadata'
import { PortScanCommandTimeoutError } from './port-scan-command-protocol'

describe('loadDarwinProcessMetadata', () => {
  beforeEach(() => {
    runPortScanCommandMock.mockReset()
    runPsInProcessMock.mockReset()
  })

  it('reads process start time and command line via runPsInProcess without spawning /bin/ps', async () => {
    runPortScanCommandMock.mockResolvedValueOnce({
      stdout: 'p101\nfcwd\nn/private/tmp/proj\\\\ect\np102\nfcwd\nn/private/tmp/tab\\tdir\n',
      spawnMs: 1
    })
    runPsInProcessMock.mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: '101 Thu Sep  3 16:02:01 2026 node /private/tmp/server.js --dev\n',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })

    const metadata = await loadDarwinProcessMetadata(new Set([101, 102]), undefined, {
      background: true,
      freshArgv: false
    })

    expect(runPortScanCommandMock).toHaveBeenCalledTimes(1)
    expect(runPortScanCommandMock).toHaveBeenCalledWith(
      '/usr/sbin/lsof',
      expect.arrayContaining(['-p', '101,102', '-d', 'cwd', '-Fn']),
      'attribution',
      undefined,
      undefined
    )
    expect(runPsInProcessMock).toHaveBeenCalledWith(
      ['-p', '101,102', '-o', 'pid=', '-o', 'lstart=', '-o', 'command='],
      expect.objectContaining({
        background: true,
        freshArgv: false,
        callerRunsPs: true
      })
    )
    expect(metadata.get(101)).toEqual({
      cwd: '/private/tmp/proj\\ect',
      creationTimeMs: new Date(2026, 8, 3, 16, 2, 1).getTime(),
      commandLine: 'node /private/tmp/server.js --dev'
    })
    expect(metadata.get(102)?.cwd).toBe('/private/tmp/tab\tdir')
  })

  it('falls back to /bin/ps through the port-scan worker when runPsInProcess returns null', async () => {
    runPortScanCommandMock
      .mockResolvedValueOnce({
        stdout: 'p101\nfcwd\nn/private/tmp/app\n',
        spawnMs: 1
      })
      .mockResolvedValueOnce({
        stdout: '  101 Thu Sep  3 16:02:01 2026 node /private/tmp/app/index.js\n',
        spawnMs: 2
      })
    runPsInProcessMock.mockResolvedValueOnce(null)

    const metadata = await loadDarwinProcessMetadata(new Set([101]))

    expect(runPortScanCommandMock).toHaveBeenCalledTimes(2)
    expect(runPortScanCommandMock).toHaveBeenNthCalledWith(
      2,
      '/bin/ps',
      ['-p', '101', '-o', 'pid=', '-o', 'lstart=', '-o', 'command='],
      'attribution',
      undefined,
      undefined
    )
    expect(metadata.get(101)).toEqual({
      cwd: '/private/tmp/app',
      creationTimeMs: new Date(2026, 8, 3, 16, 2, 1).getTime(),
      commandLine: 'node /private/tmp/app/index.js'
    })
  })

  it('throws PortScanCommandTimeoutError without spawning /bin/ps when the in-process helper is stalled', async () => {
    runPortScanCommandMock.mockResolvedValueOnce({
      stdout: 'p101\nfcwd\nn/private/tmp/app\n',
      spawnMs: 1
    })
    runPsInProcessMock.mockResolvedValueOnce({
      code: null,
      signal: 'SIGTERM',
      stdout: '',
      stderr: '',
      timedOut: true,
      outputTruncated: false,
      stalled: true
    })

    await expect(loadDarwinProcessMetadata(new Set([101]))).rejects.toThrow(
      PortScanCommandTimeoutError
    )
    expect(runPortScanCommandMock).toHaveBeenCalledTimes(1)
  })

  it('rejects without spawning /bin/ps when runPsInProcess reports truncation or non-zero exit', async () => {
    runPortScanCommandMock.mockResolvedValueOnce({
      stdout: 'p101\nfcwd\nn/private/tmp/app\n',
      spawnMs: 1
    })
    runPsInProcessMock.mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: '101 Thu Sep  3 16:02:01 2026 node',
      stderr: '',
      timedOut: false,
      outputTruncated: true
    })

    await expect(loadDarwinProcessMetadata(new Set([101]))).rejects.toThrow(
      'Port scan output is too large.'
    )
    expect(runPortScanCommandMock).toHaveBeenCalledTimes(1)

    runPortScanCommandMock.mockResolvedValueOnce({
      stdout: 'p101\nfcwd\nn/private/tmp/app\n',
      spawnMs: 1
    })
    runPsInProcessMock.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })

    await expect(loadDarwinProcessMetadata(new Set([101]))).rejects.toThrow(
      'Port scan observation is unavailable.'
    )
    expect(runPortScanCommandMock).toHaveBeenCalledTimes(2)
  })
})
