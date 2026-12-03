import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as integrity from './artifacts/artifact-integrity'
import { RuntimeTerminalArtifacts } from './artifacts/terminal-artifacts'
import { RuntimeTerminalPathResolver } from './terminal-path-resolver'

it('checks a host file outside every workspace without reading it or granting access until a click', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-terminal-stat-'))
  const file = join(root, 'notes.txt')
  const target = { worktree: { id: 'wt', path: join(root, 'workspace') }, executionHostId: 'local' }
  const host = {
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi.fn().mockResolvedValue(target)
  }
  const resolver = new RuntimeTerminalPathResolver(host, new RuntimeTerminalArtifacts(host))
  const digest = vi.spyOn(integrity, 'localTerminalArtifactContentDigest')
  try {
    await writeFile(file, 'example')
    const passive = await resolver.resolveTerminalPath(
      'wt',
      file,
      null,
      'client',
      null,
      true,
      null,
      true
    )
    expect(passive.exists).toBe(true)
    expect(passive.isDirectory).toBe(false)
    expect(passive.openTarget).toBeUndefined()
    expect(digest).not.toHaveBeenCalled()

    const clicked = await resolver.resolveTerminalPath('wt', file, null, 'client', null, true)
    expect(clicked.openTarget).toMatchObject({ kind: 'absolute-file', grantId: expect.any(String) })
  } finally {
    digest.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
