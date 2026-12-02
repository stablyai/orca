import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CrashReportStore } from './crash-report-store'

describe('CrashReportStore', () => {
  const dirs: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
  })

  it('does not overwrite retained crash reports when attachDetails fails to read disk', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-crash-store-'))
    dirs.push(dir)
    const filePath = path.join(dir, 'crash-reports.json')
    const store = new CrashReportStore(filePath)

    const first = await store.record({
      source: 'renderer',
      processType: 'Tab',
      reason: 'crashed',
      exitCode: -1073741819,
      appVersion: '1.4.285',
      platform: 'win32',
      osRelease: '10.0.22631',
      arch: 'x64',
      electronVersion: '45.4.1',
      chromeVersion: '140.0.0.0',
      details: {}
    })

    const readSpy = vi
      .spyOn(fs, 'readFile')
      .mockRejectedValueOnce(Object.assign(new Error('sharing violation'), { code: 'EBUSY' }))
    const attached = await store.attachDetails(first.id, { ptyTreeMemoryAtDeathMemoryMB: 120 })
    expect(attached).toBeNull()
    readSpy.mockRestore()

    const retained = await store.listRecent()
    expect(retained).toHaveLength(1)
    expect(retained[0]?.id).toBe(first.id)
  })
})
