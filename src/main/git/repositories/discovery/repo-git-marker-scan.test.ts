import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanGitMarkerSync } from './repo-git-marker-scan'

const tempDirs: string[] = []

function createGitDirWithConfig(config: string): string {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'orca-repo-marker-scan-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'HEAD'), 'ref: refs/heads/main\n')
  mkdirSync(join(dir, 'objects'))
  mkdirSync(join(dir, 'refs'))
  writeFileSync(join(dir, 'config'), config)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('scanGitMarkerSync core.bare config parsing', () => {
  it('classifies standard bare and non-bare configs', () => {
    const bareDir = createGitDirWithConfig('[core]\n\tbare = true\n')
    expect(scanGitMarkerSync(bareDir)).toEqual({ status: 'valid', rootPath: bareDir })

    const nonBareDir = createGitDirWithConfig('[core]\n\tbare = false\n')
    expect(scanGitMarkerSync(nonBareDir)).toEqual({ status: 'absent' })
  })

  it('honors last-wins semantics across repeated core.bare entries', () => {
    const nonBareLast = createGitDirWithConfig('[core]\n\tbare = true\n[core]\n\tbare = false\n')
    expect(scanGitMarkerSync(nonBareLast)).toEqual({ status: 'absent' })

    const bareLast = createGitDirWithConfig('[core]\n\tbare = false\n\tbare = true\n')
    expect(scanGitMarkerSync(bareLast)).toEqual({ status: 'valid', rootPath: bareLast })
  })

  it('parses inline assignments on the [core] section header line', () => {
    const inlineNonBare = createGitDirWithConfig('[core] bare = false\n')
    expect(scanGitMarkerSync(inlineNonBare)).toEqual({ status: 'absent' })
  })

  it('treats valueless bare as true and rejects invalid bare with inline comment', () => {
    const valuelessBare = createGitDirWithConfig('[core]\n\tbare = false\n\tbare\n')
    expect(scanGitMarkerSync(valuelessBare)).toEqual({ status: 'valid', rootPath: valuelessBare })

    const inlineValuelessBare = createGitDirWithConfig('[core] bare\n')
    expect(scanGitMarkerSync(inlineValuelessBare)).toEqual({
      status: 'valid',
      rootPath: inlineValuelessBare
    })

    // Git rejects `bare # comment` and `bare ; comment` as bad config lines; they do not override `bare = false`.
    const valuelessWithHashComment = createGitDirWithConfig(
      '[core]\n\tbare = false\n\tbare # comment\n'
    )
    expect(scanGitMarkerSync(valuelessWithHashComment)).toEqual({ status: 'absent' })

    const valuelessWithSemicolonComment = createGitDirWithConfig(
      '[core]\n\tbare = false\n\tbare ; comment\n'
    )
    expect(scanGitMarkerSync(valuelessWithSemicolonComment)).toEqual({ status: 'absent' })
  })

  it('ignores bare = true when it is a backslash line continuation of a previous key', () => {
    const continuedDescription = createGitDirWithConfig(
      '[core]\n\tbare = false\n\tdescription = note\\\n\tbare = true\n'
    )
    expect(scanGitMarkerSync(continuedDescription)).toEqual({ status: 'absent' })
  })

  it.each(['#', ';'])('ignores backslashes in %s comments after an apostrophe', (comment) => {
    const dir = createGitDirWithConfig(
      `[core]\nbare = false\ndescription = it's ${comment} comment\\\nbare = true\n`
    )
    expect(scanGitMarkerSync(dir)).toEqual({ status: 'valid', rootPath: dir })
  })

  it.each([
    ['quoted hash', '"# note\\\nbare = true"', false],
    ['escaped quote', '\\" # comment\\\nbare = true', true],
    ['escaped backslash', 'note\\\\\nbare = true', true]
  ])('honors continuation with a %s in a preceding value', (_label, description, bare) => {
    const dir = createGitDirWithConfig(`[core]\nbare = false\ndescription = ${description}\n`)
    expect(scanGitMarkerSync(dir)).toEqual(
      bare ? { status: 'valid', rootPath: dir } : { status: 'absent' }
    )
  })

  it.each(['f"als"e # comment', '"fa\\\nlse"', '-00k', '"\f0"'])(
    'recognizes %s as a false core.bare value',
    (value) => {
      const dir = createGitDirWithConfig(`[core]\nbare = ${value}\n`)
      expect(scanGitMarkerSync(dir)).toEqual({ status: 'absent' })
    }
  )

  it('keeps apostrophes literal in boolean values', () => {
    const dir = createGitDirWithConfig("[core]\nbare = 'false' # comment\n")
    expect(scanGitMarkerSync(dir)).toEqual({ status: 'valid', rootPath: dir })
  })

  it('reads the normalized core.bare value up to its first NUL byte', () => {
    const dir = createGitDirWithConfig('[core]\n\tbare = "false\0suffix"\n')
    expect(scanGitMarkerSync(dir)).toEqual({ status: 'absent' })
  })

  it('preserves value whitespace before a continuation into a comment', () => {
    const dir = createGitDirWithConfig('[core]\nbare = false \\\n# comment\n')
    expect(scanGitMarkerSync(dir)).toEqual({ status: 'valid', rootPath: dir })
  })

  it('recognizes an inline core section after a bracket inside a subsection name', () => {
    const dir = createGitDirWithConfig('[core]\nbare = true\n[other "]"][core] bare = false\n')
    expect(scanGitMarkerSync(dir)).toEqual({ status: 'absent' })
  })

  it('ignores bare keys outside the [core] section', () => {
    const dir = createGitDirWithConfig(
      '[core]\n\tbare = true\n[other]\n\tbare = false\n[core "sub"]\n\tbare = false\n'
    )
    expect(scanGitMarkerSync(dir)).toEqual({ status: 'valid', rootPath: dir })
  })
})
