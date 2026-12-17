import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { writeTerminalArtifactFile } from './artifact-write'
import { terminalArtifactContentBlocks, terminalArtifactContentDigest } from './artifact-integrity'
import { RuntimeTerminalFileGrants } from './file-grants'

let dir: string | undefined

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = undefined
  }
})

it('requires explicit conversion consent before replacing legacy bytes with UTF-8', async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-terminal-artifact-write-')))
  const filePath = join(dir, 'legacy.c')
  const original = Buffer.from('2f2f20d6d0cec40a', 'hex')
  await writeFile(filePath, original)
  const grants = new RuntimeTerminalFileGrants({
    resolveRuntimeFileTarget: async () => ({
      worktree: { id: 'wt' },
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })
  const grant = grants.createTerminalFileGrant({
    worktreeId: 'wt',
    absolutePath: filePath,
    stats: await stat(filePath),
    contentDigest: terminalArtifactContentDigest(original),
    contentBlocks: terminalArtifactContentBlocks(original)
  })

  await expect(
    writeTerminalArtifactFile(grants, 'id:wt', grant.id, filePath, '// 中文\n')
  ).resolves.toEqual({ ok: false, diskConflict: 'not-utf8' })
  const unchanged = await readFile(filePath)
  expect(unchanged.length).toBe(original.length)
  expect(unchanged.equals(original)).toBe(true)

  await expect(
    writeTerminalArtifactFile(grants, 'id:wt', grant.id, filePath, '// 中文\n', undefined, true)
  ).resolves.toEqual({ ok: true })
  expect(await readFile(filePath, 'utf8')).toBe('// 中文\n')
})
