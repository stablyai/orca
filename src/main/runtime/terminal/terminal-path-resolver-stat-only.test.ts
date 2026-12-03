import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as integrity from './artifacts/artifact-integrity'
import { RuntimeTerminalArtifacts } from './artifacts/terminal-artifacts'
import { RuntimeTerminalPathResolver } from './terminal-path-resolver'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return { ...fs, stat: vi.fn(fs.stat) }
})

function resolverForWorkspace(workspacePath: string): RuntimeTerminalPathResolver {
  const target = { worktree: { id: 'wt', path: workspacePath }, executionHostId: 'local' }
  const host = {
    requireStore: vi.fn(),
    resolveRuntimeFileTarget: vi.fn().mockResolvedValue(target)
  }
  return new RuntimeTerminalPathResolver(host, new RuntimeTerminalArtifacts(host))
}

it('checks a host file outside every workspace without reading it or granting access until a click', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-terminal-stat-'))
  const file = join(root, 'notes.txt')
  const resolver = resolverForWorkspace(join(root, 'workspace'))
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
    expect(passive.exists).toBe(process.platform !== 'win32')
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

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'offers an outside file only while the host can read it',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-terminal-stat-'))
    const file = join(root, 'notes.txt')
    const resolver = resolverForWorkspace(join(root, 'workspace'))
    const resolve = (statOnly: boolean) =>
      resolver.resolveTerminalPath('wt', file, null, 'client', null, true, null, statOnly)
    try {
      await writeFile(file, 'example', { mode: 0o000 })
      await expect(resolve(false)).rejects.toMatchObject({ code: 'EACCES' })
      await expect(resolve(true)).resolves.toMatchObject({ exists: false })

      await chmod(file, 0o600)
      const passive = await resolve(true)
      expect(passive.exists).toBe(true)
      expect(passive.openTarget).toBeUndefined()
      await expect(resolve(false)).resolves.toMatchObject({
        openTarget: { kind: 'absolute-file', grantId: expect.any(String) }
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('leaves an outside Windows drive-letter path unprobed without a workspace owner', async () => {
  const platform = process.platform
  const file = 'D:/notes/document.txt'
  const resolver = resolverForWorkspace('C:/workspace')
  // The simulated drive never reaches the filesystem, including on the broken implementation.
  vi.mocked(stat).mockRejectedValueOnce(new Error('Unexpected filesystem lookup'))
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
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
    expect(passive.exists).toBe(false)
    expect(stat).not.toHaveBeenCalledWith(file)
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.mocked(stat).mockReset()
  }
})
