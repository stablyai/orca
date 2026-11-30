import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { attachmentDialogDefaultPath } from './attachment-dialog-default-path'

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

  it('preserves a trailing space that belongs to the directory name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    mkdirSync(join(dir, 'src '))
    expect(await attachmentDialogDefaultPath(join(dir, 'src '))).toBe(join(dir, 'src '))
  })
})
