import { describe, expect, it } from 'vitest'
import {
  extractMissingWorkingDirectoryPath,
  isMissingWorkingDirectoryMessage,
  isMissingWorkingDirectoryOnlyError
} from '../../../shared/terminal/pty/lifecycle/missing-working-directory-message'

describe('missing working directory message parsing', () => {
  it('extracts a missing external volume path from local and IPC-wrapped errors', () => {
    const raw =
      'Working directory "/Volumes/Work SSD/repo" does not exist. It may have been deleted or is on an unmounted volume (cwd: /Volumes/Work SSD/repo, arch: arm64, platform: darwin 25.0.0, orca: 0.0.0-dev).'
    const wrapped = `Error invoking remote method 'pty:spawn': Error: ${raw}`

    expect(extractMissingWorkingDirectoryPath(raw)).toBe('/Volumes/Work SSD/repo')
    expect(extractMissingWorkingDirectoryPath(wrapped)).toBe('/Volumes/Work SSD/repo')
    expect(isMissingWorkingDirectoryMessage(raw)).toBe(true)
    expect(isMissingWorkingDirectoryMessage(wrapped)).toBe(true)
    expect(isMissingWorkingDirectoryOnlyError(raw)).toBe(true)
    expect(isMissingWorkingDirectoryOnlyError(wrapped)).toBe(true)
  })

  it('recognizes not-a-directory errors without treating them as mountable folders', () => {
    const error = 'Working directory "/Volumes/Work SSD/file.txt" is not a directory.'

    expect(extractMissingWorkingDirectoryPath(error)).toBeNull()
    expect(isMissingWorkingDirectoryMessage(error)).toBe(true)
    expect(isMissingWorkingDirectoryOnlyError(error)).toBe(false)
  })

  it('rejects unrelated errors and mixed multi-line errors for only-error checks', () => {
    expect(extractMissingWorkingDirectoryPath('spawn zsh ENOENT')).toBeNull()
    expect(isMissingWorkingDirectoryMessage('spawn zsh ENOENT')).toBe(false)
    expect(
      isMissingWorkingDirectoryOnlyError(
        'Working directory "/Volumes/Work SSD/repo" does not exist.\nspawn zsh ENOENT'
      )
    ).toBe(false)
  })
})
