import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isAuthorizedJavaFile } from './authorized-file'

it('restricts Java requests to canonical files in the chosen project', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-java-')))
  try {
    const project = join(dir, 'app')
    const sibling = join(dir, 'app-extra')
    mkdirSync(project)
    mkdirSync(sibling)
    const inside = join(project, 'Test.java')
    const outside = join(sibling, 'Test.java')
    writeFileSync(inside, '')
    writeFileSync(outside, '')
    symlinkSync(sibling, join(project, 'link'), 'junction')
    expect(await isAuthorizedJavaFile(project, inside)).toBe(true)
    expect(await isAuthorizedJavaFile(project, outside)).toBe(false)
    expect(await isAuthorizedJavaFile(project, join(project, 'link', 'Test.java'))).toBe(false)
    expect(await isAuthorizedJavaFile('', inside)).toBe(false)
    const nested = join(project, 'linked')
    mkdirSync(nested)
    writeFileSync(join(nested, '.git'), 'gitdir: ../.git/worktrees/linked')
    const linked = join(nested, 'Test.java')
    writeFileSync(linked, '')
    expect(await isAuthorizedJavaFile(project, linked)).toBe(false)
    expect(await isAuthorizedJavaFile(nested, linked)).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
