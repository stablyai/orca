import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import * as integrity from './artifacts/artifact-integrity'
import { RuntimeTerminalArtifacts } from './artifacts/terminal-artifacts'
import { RuntimeTerminalPathResolver } from './terminal-path-resolver'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return { ...fs, stat: vi.fn(fs.stat) }
})

function resolverForWorkspace(
  workspacePath: string,
  siblingPath?: string
): RuntimeTerminalPathResolver {
  const target = { worktree: { id: 'wt', path: workspacePath }, executionHostId: 'local' }
  const host = {
    requireStore: vi.fn().mockReturnValue({
      getSettings: () => ({}),
      getRepos: () => (siblingPath ? [{ id: 'sibling', path: siblingPath }] : [])
    }),
    resolveRuntimeFileTarget: vi.fn().mockResolvedValue(target),
    resolveKnownWorkspaceFileTarget: vi.fn().mockImplementation(async (file: string) => {
      const relativePath = siblingPath ? relativePathInsideRoot(siblingPath, file) : null
      return relativePath === null
        ? null
        : { worktree: { id: 'sibling', path: siblingPath }, executionHostId: 'local', relativePath }
    })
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

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'checks read access on a sibling workspace file while keeping its directory link',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-terminal-stat-'))
    const workspace = join(root, 'workspace')
    const sibling = join(root, 'sibling')
    const file = join(sibling, 'notes.txt')
    const resolver = resolverForWorkspace(workspace, sibling)
    const check = (path: string) =>
      resolver.resolveTerminalPath('wt', path, null, 'client', null, true, null, true)
    try {
      await mkdir(workspace)
      await mkdir(sibling)
      await writeFile(file, 'example', { mode: 0o000 })
      await expect(check(file)).resolves.toMatchObject({ worktree: 'sibling', exists: false })
      await expect(check(sibling)).resolves.toMatchObject({
        worktree: 'sibling',
        relativePath: '',
        exists: true,
        isDirectory: true
      })
      await chmod(file, 0o600)
      const readable = await check(file)
      expect(readable).toMatchObject({
        worktree: 'sibling',
        relativePath: 'notes.txt',
        exists: true
      })
      expect(readable.openTarget).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'does not stat a Windows drive spelling during a passive check on a POSIX host',
  async () => {
    const file = 'D:/notes/document.txt'
    const resolver = resolverForWorkspace('/Users/me/proj')
    vi.mocked(stat).mockClear()
    vi.mocked(stat).mockRejectedValueOnce(new Error('Unexpected filesystem lookup'))
    try {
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
      expect(stat).not.toHaveBeenCalled()
    } finally {
      vi.mocked(stat).mockReset()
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
