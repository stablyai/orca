import { describe, expect, it } from 'vitest'
import { extractFirstDiffPath } from './msp-timeline-items'

describe('extractFirstDiffPath', () => {
  it('returns the destination path for modified and added files', () => {
    const edited = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new'
    ].join('\n')
    const added = [
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1 @@',
      '+export const created = true'
    ].join('\n')
    const renamed = [
      'diff --git a/src/before.ts b/src/after.ts',
      '--- a/src/before.ts',
      '+++ b/src/after.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b'
    ].join('\n')

    expect(extractFirstDiffPath(edited)).toBe('src/a.ts')
    expect(extractFirstDiffPath(added)).toBe('src/new.ts')
    expect(extractFirstDiffPath(renamed)).toBe('src/after.ts')
  })

  it('falls back to the --- header path when a file is deleted', () => {
    const deletedGit = [
      'diff --git a/src/obsolete.ts b/src/obsolete.ts',
      'deleted file mode 100644',
      '--- a/src/obsolete.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-export const a = 1',
      '-export const b = 2'
    ].join('\n')
    const deletedPlain = [
      '--- src/removed.ts\t2026-12-27 00:00:00',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-old'
    ].join('\n')

    expect(extractFirstDiffPath(deletedGit)).toBe('src/obsolete.ts')
    expect(extractFirstDiffPath(deletedPlain)).toBe('src/removed.ts')
  })

  it('returns null when neither header names a real file path', () => {
    expect(extractFirstDiffPath('--- /dev/null\n+++ /dev/null\n')).toBeNull()
    expect(extractFirstDiffPath('no diff headers here')).toBeNull()
  })
})
