import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveBrowserPdf } from './browser-format'

describe('saveBrowserPdf', () => {
  let tempDir: string
  let previousTmpDir: string | undefined

  beforeEach(() => {
    previousTmpDir = process.env.ORCA_BROWSER_SCREENSHOT_TMPDIR
    tempDir = mkdtempSync(join(tmpdir(), 'orca-pdf-format-test-'))
    process.env.ORCA_BROWSER_SCREENSHOT_TMPDIR = tempDir
  })

  afterEach(() => {
    if (previousTmpDir === undefined) {
      delete process.env.ORCA_BROWSER_SCREENSHOT_TMPDIR
    } else {
      process.env.ORCA_BROWSER_SCREENSHOT_TMPDIR = previousTmpDir
    }
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('omits omittedFrames unless the host reported a positive integer count', () => {
    const data = Buffer.from('%PDF-1.4').toString('base64')
    const meta = { runtimeId: 'runtime-1' }

    const fromOlderHost = saveBrowserPdf({ id: 'req-old', ok: true, _meta: meta, result: { data } })
    expect(Object.keys(fromOlderHost.result).sort()).toEqual(['expiresAt', 'path'])
    expect(readFileSync(fromOlderHost.result.path, 'utf8')).toBe('%PDF-1.4')

    const zeroOmitted = saveBrowserPdf({
      id: 'req-zero',
      ok: true,
      _meta: meta,
      result: { data, omittedFrames: 0 }
    })
    expect(Object.keys(zeroOmitted.result).sort()).toEqual(['expiresAt', 'path'])

    const twoOmitted = saveBrowserPdf({
      id: 'req-two',
      ok: true,
      _meta: meta,
      result: { data, omittedFrames: 2 }
    })
    expect(Object.keys(twoOmitted.result).sort()).toEqual(['expiresAt', 'omittedFrames', 'path'])
    expect(twoOmitted.result.omittedFrames).toBe(2)
  })
})
