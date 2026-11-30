import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { attachmentDialogDefaultPath } from './attachment-dialog-default-path'

describe('attachmentDialogDefaultPath', () => {
  it('answers an existing absolute directory unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    expect(attachmentDialogDefaultPath(dir)).toBe(dir)
  })

  it('reads an empty, relative, missing or file path as no preference', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    const file = join(dir, 'note.md')
    writeFileSync(file, '')

    expect(attachmentDialogDefaultPath(undefined)).toBeUndefined()
    expect(attachmentDialogDefaultPath('')).toBeUndefined()
    expect(attachmentDialogDefaultPath('   ')).toBeUndefined()
    expect(attachmentDialogDefaultPath('relative/dir')).toBeUndefined()
    expect(attachmentDialogDefaultPath(join(dir, 'missing'))).toBeUndefined()
    expect(attachmentDialogDefaultPath(file)).toBeUndefined()
    expect(attachmentDialogDefaultPath(42)).toBeUndefined()
  })

  it('keeps a workspace that only just gained its first nested folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    mkdirSync(join(dir, 'src'))
    expect(attachmentDialogDefaultPath(dir)).toBe(dir)
  })

  it('preserves a trailing space that belongs to the directory name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-picker-'))
    mkdirSync(join(dir, 'src '))
    expect(attachmentDialogDefaultPath(join(dir, 'src '))).toBe(join(dir, 'src '))
  })
})
