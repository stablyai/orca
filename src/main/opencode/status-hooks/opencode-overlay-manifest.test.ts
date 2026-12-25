import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as retryOps from '../../../shared/file-write/windows-retry-file-operations'
import {
  OPENCODE_OVERLAY_MANIFEST_FILE,
  readOpenCodeOverlayManifest,
  writeOpenCodeOverlayManifest
} from './opencode-overlay-manifest'

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-overlay-manifest-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('writeOpenCodeOverlayManifest', () => {
  it('round-trips the entries the next launch clears', () => {
    const dir = makeDir()
    writeOpenCodeOverlayManifest(dir, {
      topLevelEntries: ['opencode.json'],
      pluginEntries: ['status.js']
    })

    expect(readOpenCodeOverlayManifest(dir)).toEqual({
      topLevelEntries: ['opencode.json'],
      pluginEntries: ['status.js']
    })
  })

  it('keeps the previous manifest and no temp file when publishing fails', () => {
    const dir = makeDir()
    writeOpenCodeOverlayManifest(dir, { topLevelEntries: ['before.json'], pluginEntries: [] })
    const previous = readFileSync(join(dir, OPENCODE_OVERLAY_MANIFEST_FILE), 'utf8')

    const publish = vi.spyOn(retryOps, 'renameFileWithWindowsRetry').mockImplementation(() => {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    })
    try {
      expect(() =>
        writeOpenCodeOverlayManifest(dir, { topLevelEntries: ['after.json'], pluginEntries: [] })
      ).toThrow()
    } finally {
      publish.mockRestore()
    }

    expect(readFileSync(join(dir, OPENCODE_OVERLAY_MANIFEST_FILE), 'utf8')).toBe(previous)
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([])
  })
})
