import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { readFileMock, readFileSyncMock } = vi.hoisted(() => ({
  readFileMock: vi.fn(),
  readFileSyncMock: vi.fn()
}))

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  readFileSync: readFileSyncMock
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  readFile: readFileMock
}))

import {
  legacyDaemonMayStillRun,
  legacyDaemonProcessMayBeAlive
} from './daemon-legacy-process-liveness'

describe('legacy daemon EPERM boundaries', () => {
  afterEach(() => {
    readFileMock.mockReset()
    readFileSyncMock.mockReset()
    vi.restoreAllMocks()
  })

  it('never treats EPERM while reading the pid file as proof the daemon exited', async () => {
    const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    readFileMock.mockRejectedValue(eperm)
    readFileSyncMock.mockImplementation(() => {
      throw eperm
    })

    await expect(legacyDaemonMayStillRun('/tmp/orca-runtime', 5)).resolves.toBe(true)
    expect(legacyDaemonProcessMayBeAlive('/tmp/orca-runtime', 5)).toBe(true)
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
