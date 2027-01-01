import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { resolveFilePath } from './file-open-path'

let base = ''

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

function createContext(
  isRemote: boolean,
  cwd: string,
  rootPath: string,
  hostId?: string
): HandlerContext {
  return {
    flags: new Map(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveFilePath only reads isRemote and calls worktree.show.
    client: {
      isRemote,
      call: async () => ({
        result: { worktree: { path: rootPath, ...(hostId ? { hostId } : {}) } }
      })
    } as unknown as HandlerContext['client'],
    cwd,
    json: false
  }
}

const ROOT_TARGET_ERROR = 'The selected worktree root is a directory, not a file-open target.'

it('resolves ./ against the physical cwd when the worktree root is a symlinked spelling', async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-')))
  mkdirSync(join(base, 'real', 'repo', 'src'), { recursive: true })
  symlinkSync(join(base, 'real'), join(base, 'alias'), 'junction')
  const ctx = createContext(false, join(base, 'real', 'repo', 'src'), join(base, 'alias', 'repo'))

  expect(await resolveFilePath(ctx, 'id:wt-1', './App.tsx')).toBe('src/App.tsx')
})

it('relativizes absolute paths across symlinked and physical worktree spellings without dereferencing inside the worktree', async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-')))
  mkdirSync(join(base, 'real', 'repo', 'src'), { recursive: true })
  mkdirSync(join(base, 'real', 'repo', 'other'), { recursive: true })
  symlinkSync(join(base, 'real'), join(base, 'alias'), 'junction')
  symlinkSync(
    join(base, 'real', 'repo', 'other'),
    join(base, 'real', 'repo', 'src', 'linked'),
    'junction'
  )

  const symlinkRootCtx = createContext(
    false,
    join(base, 'real', 'repo'),
    join(base, 'alias', 'repo')
  )
  const physicalRootCtx = createContext(
    false,
    join(base, 'alias', 'repo'),
    join(base, 'real', 'repo')
  )

  expect(
    await resolveFilePath(symlinkRootCtx, 'id:wt-1', join(base, 'real', 'repo', 'src', 'App.tsx'))
  ).toBe('src/App.tsx')
  expect(
    await resolveFilePath(physicalRootCtx, 'id:wt-1', join(base, 'alias', 'repo', 'src', 'App.tsx'))
  ).toBe('src/App.tsx')
  expect(
    await resolveFilePath(
      physicalRootCtx,
      'id:wt-1',
      join(base, 'alias', 'repo', 'deleted', 'gone.ts')
    )
  ).toBe('deleted/gone.ts')
  expect(
    await resolveFilePath(
      physicalRootCtx,
      'id:wt-1',
      join(base, 'alias', 'repo', 'src', 'linked', 'file.ts')
    )
  ).toBe('src/linked/file.ts')
  await expect(
    resolveFilePath(symlinkRootCtx, 'id:wt-1', join(base, 'real', 'repo'))
  ).rejects.toThrow(ROOT_TARGET_ERROR)
  await expect(
    resolveFilePath(physicalRootCtx, 'id:wt-1', join(base, 'alias', 'repo'))
  ).rejects.toThrow(ROOT_TARGET_ERROR)
})

it('resolves ../ from the physical cwd and leaves paths outside the worktree raw', async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-')))
  const repo = join(base, 'real', 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(repo, 'other'))
  mkdirSync(join(base, 'links'))
  symlinkSync(join(repo, 'src'), join(base, 'links', 'src'), 'junction')
  symlinkSync(join(repo, 'other'), join(base, 'links', 'README.md'), 'junction')
  symlinkSync(repo, join(base, 'alias'), 'junction')
  const ctx = createContext(false, join(base, 'links', 'src'), join(base, 'alias'))

  expect(await resolveFilePath(ctx, 'id:wt-1', '../README.md')).toBe('README.md')
  const outside = join(base, 'real', 'secret.txt')
  expect(await resolveFilePath(ctx, 'id:wt-1', outside)).toBe(outside)
})

it('does not resolve local symlinks for remote clients or non-local worktrees', async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-file-open-')))
  mkdirSync(join(base, 'real', 'repo', 'src'), { recursive: true })
  symlinkSync(join(base, 'real'), join(base, 'alias'), 'junction')
  const physicalFile = join(base, 'real', 'repo', 'src', 'App.tsx')

  const remoteCtx = createContext(true, join(base, 'real', 'repo'), join(base, 'alias', 'repo'))
  const sshCtx = createContext(
    false,
    join(base, 'real', 'repo', 'src'),
    join(base, 'alias', 'repo'),
    'ssh:devbox'
  )

  expect(await resolveFilePath(remoteCtx, 'id:wt-1', physicalFile)).toBe(physicalFile)
  expect(await resolveFilePath(sshCtx, 'id:wt-1', physicalFile)).toBe(physicalFile)
  expect(await resolveFilePath(sshCtx, 'id:wt-1', './App.tsx')).toBe(physicalFile)
})

it.each([
  { isRemote: false, typedPath: './App.tsx', expected: 'src/App.tsx' },
  { isRemote: false, typedPath: '../README.md', expected: 'README.md' },
  { isRemote: false, typedPath: '..', expected: ROOT_TARGET_ERROR },
  // Why: a shell `$DIR/file` with DIR ending in `/` doubles the separator; the runtime rejects empty segments.
  { isRemote: false, typedPath: 'lib//index.ts', expected: 'lib/index.ts' },
  { isRemote: true, typedPath: './App.tsx', expected: 'App.tsx' },
  { isRemote: true, typedPath: '.', expected: ROOT_TARGET_ERROR },
  { isRemote: true, typedPath: './', expected: ROOT_TARGET_ERROR }
])(
  'resolves $typedPath from <root>/src (remote: $isRemote)',
  async ({ isRemote, typedPath, expected }) => {
    const root = join(tmpdir(), 'orca-file-open-root')
    const ctx = createContext(isRemote, join(root, 'src'), root)

    const result = await resolveFilePath(ctx, 'id:wt-1', typedPath).catch(
      (error: Error) => error.message
    )

    expect(result).toBe(expected)
  }
)

it('maps a Linux path into a UNC worktree when the WSL caller stands on a drive path', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
  try {
    // The bridge collapses /mnt/c/Users/u to a drive cwd but still names the caller's distro.
    const ctx = createContext(false, 'C:\\Users\\u', '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj')
    expect(await resolveFilePath(ctx, 'id:wt-1', '/home/u/proj/src/a.ts')).toBe('src/a.ts')
  } finally {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
  }
})

it('maps a Linux path with a backslash filename into a UNC worktree', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
  try {
    const ctx = createContext(false, 'C:\\Users\\u', '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj')
    expect(await resolveFilePath(ctx, 'id:wt-1', '/home/u/proj/src/a\\b.txt')).toBe(
      'src/a\uF05Cb.txt'
    )
  } finally {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
  }
})

it('maps a Linux path into a UNC worktree from WSL_DISTRO_NAME off Windows', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: 'linux' })
  vi.stubEnv('WSL_DISTRO_NAME', 'Ubuntu')
  try {
    const ctx = createContext(false, '/home/u', '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj')
    expect(await resolveFilePath(ctx, 'id:wt-1', '/home/u/proj/src/a.ts')).toBe('src/a.ts')
  } finally {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllEnvs()
  }
})

it.each([
  { platform: 'win32', distro: '', isRemote: true, typed: '.\\src\\a.ts', expected: 'src/a.ts' },
  { platform: 'win32', distro: '', isRemote: false, typed: 'src\\a.ts', expected: 'src/a.ts' },
  { platform: 'win32', distro: 'Ubuntu', isRemote: true, typed: './a\\b.ts', expected: 'a\\b.ts' },
  { platform: 'linux', distro: '', isRemote: true, typed: './a\\b.ts', expected: 'a\\b.ts' }
])(
  'sends $typed as $expected from $platform (WSL distro: "$distro", remote: $isRemote)',
  async ({ platform, distro, isRemote, typed, expected }) => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: platform })
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', distro)
    try {
      const ctx = createContext(isRemote, '/home/u/proj', '/home/u/proj')
      expect(await resolveFilePath(ctx, 'id:wt-1', typed)).toBe(expected)
    } finally {
      Object.defineProperty(process, 'platform', original)
      vi.unstubAllEnvs()
    }
  }
)
