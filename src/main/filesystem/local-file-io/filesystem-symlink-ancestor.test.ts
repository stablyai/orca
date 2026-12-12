import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { resolveSymlinkedFileBelowRoot } from './filesystem-symlink-ancestor'

const base = mkdtempSync(join(tmpdir(), 'orca-symlinked-file-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe.skipIf(process.platform === 'win32')('resolveSymlinkedFileBelowRoot', () => {
  it('spells an inside target under the root as given, and answers null for anything else', async () => {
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

    expect(await resolveSymlinkedFileBelowRoot(root, join(root, 'link.md'))).toBe(
      join(root, 'target.md')
    )
    expect(await resolveSymlinkedFileBelowRoot(root, join(root, 'link-outside.md'))).toBeNull()
    expect(await resolveSymlinkedFileBelowRoot(root, join(root, 'dangling.md'))).toBeNull()
    expect(await resolveSymlinkedFileBelowRoot(root, join(root, 'target.md'))).toBeNull()
    expect(
      await resolveSymlinkedFileBelowRoot(root, join(base, 'outside', 'outside.md'))
    ).toBeNull()
  })
})
