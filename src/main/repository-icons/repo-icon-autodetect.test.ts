import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectRepoLocalMetadata } from './repo-icon-autodetect'

describe('detectRepoLocalMetadata', () => {
  let repoPath: string

  beforeEach(() => {
    repoPath = mkdtempSync(join(tmpdir(), 'repo-icon-autodetect-'))
  })

  afterEach(() => {
    rmSync(repoPath, { recursive: true, force: true })
  })

  it('does not publish an image reached through a directory link outside the repository', async () => {
    const checkout = join(repoPath, 'project')
    mkdirSync(checkout)
    writeFileSync(
      join(checkout, 'package.json'),
      JSON.stringify({ homepage: 'https://internal.example' })
    )
    writeFileSync(join(repoPath, 'logo.png'), Buffer.from('89504e470d0a1a0a00000000', 'hex'))
    symlinkSync(
      repoPath,
      join(checkout, 'public'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const { repoIcon } = await detectRepoLocalMetadata({
      repoPath: checkout,
      kind: 'folder',
      executionHostId: 'local'
    })

    expect(repoIcon).toBeUndefined()
  })

  it('uses the homepage favicon from a package.json saved with a UTF-8 BOM', async () => {
    writeFileSync(
      join(repoPath, 'package.json'),
      `\uFEFF${JSON.stringify({ name: 'demo', homepage: 'https://demo.example' })}`
    )

    const { repoIcon } = await detectRepoLocalMetadata({
      repoPath,
      kind: 'folder',
      executionHostId: 'local'
    })

    expect(repoIcon).toMatchObject({ type: 'image', source: 'favicon' })
  })
})
