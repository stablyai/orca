import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { readFileMock } = vi.hoisted(() => ({ readFileMock: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  readFile: readFileMock
}))

import { legacyDaemonMayStillRun } from './daemon-legacy-process-liveness'

describe('legacy daemon EPERM boundaries', () => {
  afterEach(() => {
    readFileMock.mockReset()
    vi.restoreAllMocks()
  })

  it('never treats EPERM while reading the pid file as proof the daemon exited', async () => {
    const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    readFileMock.mockRejectedValue(eperm)

    await expect(legacyDaemonMayStillRun('/tmp/orca-runtime', 5)).resolves.toBe(true)
  })

  it('keeps EPERM from process.kill conservative when the PID still belongs to the current user', async () => {
    const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    readFileMock.mockResolvedValue(JSON.stringify({ pid: process.pid }))
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw eperm
    })

    await expect(legacyDaemonMayStillRun('/tmp/orca-runtime', 5)).resolves.toBe(true)
  })
})
