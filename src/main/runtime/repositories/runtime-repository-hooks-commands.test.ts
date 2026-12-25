import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RuntimeRepositoryHooksCommands } from './runtime-repository-hooks-commands'
import type { WorkspaceHookOwner } from '../../../shared/workspace-setup/hooks/workspace-hook-owner'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('RuntimeRepositoryHooksCommands.inspectRepoSetupScriptImports', () => {
  it('detects pnpm install when pnpm-lock.yaml exceeds the 256 KiB read cap', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'orca-setup-imports-'))
    tempDirs.push(repoDir)

    await writeFile(join(repoDir, 'package.json'), JSON.stringify({ name: 'demo' }), 'utf-8')
    await writeFile(
      join(repoDir, 'pnpm-lock.yaml'),
      `lockfileVersion: 9.0\n${'a'.repeat(300_000)}`,
      'utf-8'
    )

    const repo: WorkspaceHookOwner = {
      id: 'repo-1',
      displayName: 'demo',
      path: repoDir
    }
    const commands = new RuntimeRepositoryHooksCommands({
      resolveRepo: async () => repo,
      readCreateSourceHooks: async () => undefined
    })

    const candidates = await commands.inspectRepoSetupScriptImports('id:repo-1')
    const packageManager = candidates.find((candidate) => candidate.provider === 'package-manager')
    expect(packageManager?.setup).toBe('pnpm install')
  })
})
