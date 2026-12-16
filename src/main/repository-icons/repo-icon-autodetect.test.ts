import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
