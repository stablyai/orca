import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { resolveSymlinkedFilesBelowRoot } from './filesystem-symlink-ancestor'

const base = mkdtempSync(join(tmpdir(), 'orca-symlinked-file-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe.skipIf(process.platform === 'win32')('resolveSymlinkedFilesBelowRoot', () => {
  it('spells an inside target under the root as given, an outside file by its real path, and null for anything else', async () => {
    // Why: a linked root spells paths unlike realpath, as /tmp does /private/tmp on macOS.
    const root = join(base, 'root-link')
    mkdirSync(join(base, 'repo'))
    mkdirSync(join(base, 'outside'))
    symlinkSync(join(base, 'repo'), root)
    writeFileSync(join(base, 'repo', 'target.md'), '')
    writeFileSync(join(base, 'outside', 'outside.md'), '')
    symlinkSync('target.md', join(base, 'repo', 'link.md'))
    symlinkSync(join(base, 'outside', 'outside.md'), join(base, 'repo', 'link-outside.md'))
    symlinkSync('missing.md', join(base, 'repo', 'dangling.md'))
    // Why: a watch on an outside target's folder must never be asked for a folder's whole tree or the filesystem root.
    symlinkSync(join(base, 'outside'), join(base, 'repo', 'link-folder'))
    symlinkSync('/', join(base, 'repo', 'link-root'))

    expect(
      await resolveSymlinkedFilesBelowRoot(root, [
        join(root, 'link.md'),
        join(root, 'link-outside.md'),
        join(root, 'dangling.md'),
        join(root, 'target.md'),
        join(base, 'outside', 'outside.md'),
        join(root, 'link-folder'),
        join(root, 'link-root'),
        'link.md'
      ])
    ).toEqual([
      join(root, 'target.md'),
      realpathSync(join(base, 'outside', 'outside.md')),
      null,
      null,
      null,
      null,
      null,
      null
    ])
  })
})
