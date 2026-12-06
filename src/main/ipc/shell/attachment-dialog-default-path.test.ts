import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as networkSharePath from '../filesystem/access/automatic-load-path-text'
import {
  attachmentDialogDefaultPath,
  isRejectedNetworkShare
} from './attachment-dialog-default-path'

vi.mock('node:fs/promises', { spy: true })
vi.mock('../filesystem/access/automatic-load-path-text', { spy: true })

describe('attachmentDialogDefaultPath', () => {
  it('answers an existing absolute directory unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    expect(await attachmentDialogDefaultPath(dir)).toBe(dir)
  })

  it('reads an empty, relative, missing or file path as no preference', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    const file = join(dir, 'note.md')
    writeFileSync(file, '')

    expect(await attachmentDialogDefaultPath(undefined)).toBeUndefined()
    expect(await attachmentDialogDefaultPath('')).toBeUndefined()
    expect(await attachmentDialogDefaultPath('   ')).toBeUndefined()
    expect(await attachmentDialogDefaultPath('relative/dir')).toBeUndefined()
    expect(await attachmentDialogDefaultPath(join(dir, 'missing'))).toBeUndefined()
    expect(await attachmentDialogDefaultPath(file)).toBeUndefined()
    expect(await attachmentDialogDefaultPath(42)).toBeUndefined()
  })

  it('keeps a workspace that only just gained its first nested folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    mkdirSync(join(dir, 'src'))
    expect(await attachmentDialogDefaultPath(dir)).toBe(dir)
  })

  it('keeps a timed-out probe in flight until its filesystem operation finishes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    let release!: () => void
    const stalled = new Promise<void>((resolve) => {
      release = resolve
    })
    const stats = await fs.stat(dir)
    const stat = vi
      .mocked(fs.stat)
      .mockClear()
      .mockImplementationOnce(async () => {
        await stalled
        return stats
      })
    vi.useFakeTimers()
    try {
      const first = attachmentDialogDefaultPath(dir)
      await vi.runAllTimersAsync()
      expect(await first).toBeUndefined()
      expect(await attachmentDialogDefaultPath(dir)).toBeUndefined()
      expect(stat).toHaveBeenCalledTimes(1)
      release()
      await stat.mock.results[0].value
      expect(await attachmentDialogDefaultPath(dir)).toBe(dir)
    } finally {
      release()
      stat.mockRestore()
      vi.useRealTimers()
    }
  })

  it('preserves a trailing space that belongs to the directory name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    mkdirSync(join(dir, 'src '))
    expect(await attachmentDialogDefaultPath(join(dir, 'src '))).toBe(join(dir, 'src '))
  })

  it('rejects a network share before any filesystem call', async () => {
    const isNetworkSharePath = vi
      .mocked(networkSharePath.isNetworkSharePath)
      .mockClear()
      .mockReturnValueOnce(true)
    const stat = vi.mocked(fs.stat).mockClear()

    // A platform-absolute candidate reaches the guard on macOS/Linux too; a UNC literal is not
    // `isAbsolute` there, so it would never exercise the guard.
    expect(await attachmentDialogDefaultPath('/mnt/untrusted-share')).toBeUndefined()
    expect(stat).not.toHaveBeenCalled()

    isNetworkSharePath.mockRestore()
    stat.mockRestore()
  })

  it('strips the verbatim prefix so a device-namespace share keeps its host for the guard', () => {
    // The dialog's guard sees the host a verbatim prefix would otherwise hide; real parsing, no mocks.
    const seen: string[] = []
    expect(
      isRejectedNetworkShare('\\\\?\\UNC\\untrusted-host\\share\\repo', (path) => {
        seen.push(path)
        return true
      })
    ).toBe(true)
    expect(seen).toEqual(['\\\\untrusted-host\\share\\repo'])
  })
})
