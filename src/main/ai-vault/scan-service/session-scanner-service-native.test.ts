import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveNativeScanner, supportsNativeScannerRoots } from './session-scanner-service-native'

const local = {
  platform: 'darwin' as const,
  arch: 'arm64',
  desktop: true,
  packaged: true,
  appPath: '/orca/app',
  resourcesPath: '/orca/resources',
  release: 'darwin',
  argv: [],
  env: { ORCA_USE_RUST_SCANNER: '1' }
}

describe('native scanner selection', () => {
  it('selects the staged binary only for an opted-in local desktop with an executable', async () => {
    expect(await resolveNativeScanner(local, () => true)).toBe(
      join(local.resourcesPath, 'bin', 'orca-session-scanner')
    )
    expect(await resolveNativeScanner({ ...local, env: {} }, () => true)).toBeNull()
    expect(await resolveNativeScanner(local, () => false)).toBeNull()
    expect(await resolveNativeScanner({ ...local, argv: ['--serve'] }, () => true)).toBeNull()
    expect(await resolveNativeScanner({ ...local, desktop: false }, () => true)).toBeNull()
    expect(await resolveNativeScanner({ ...local, platform: 'win32' }, () => true)).toBeNull()
  })

  it('selects the linked worktree binary on Linux and leaves WSL on Node', async () => {
    const linux = { ...local, packaged: false, platform: 'linux' as const, arch: 'x64' }
    expect(await resolveNativeScanner(linux, () => true)).toBe(
      join(
        local.appPath,
        'native',
        'orca-session-scanner',
        '.build',
        'linux-x64',
        'orca-session-scanner'
      )
    )
    expect(
      await resolveNativeScanner({ ...linux, release: '6.6-microsoft-standard' }, () => true)
    ).toBeNull()
    expect(
      await resolveNativeScanner(
        { ...linux, env: { ...linux.env, WSL_INTEROP: '/run/wsld' } },
        () => true
      )
    ).toBeNull()
  })

  it('falls back to Node when roots include unsupported sources', () => {
    expect(supportsNativeScannerRoots(null)).toBe(true)
    expect(supportsNativeScannerRoots({ claudeProjectsDir: '/tmp/claude', wslHomeDirs: [] })).toBe(
      true
    )
    expect(supportsNativeScannerRoots({ wslHomeDirs: ['/home/user'] })).toBe(false)
    expect(supportsNativeScannerRoots({ wslOpenCodeReaders: [{}] })).toBe(false)
    expect(supportsNativeScannerRoots({ devinAccountCliDirs: ['/tmp/devin'] })).toBe(false)
    expect(supportsNativeScannerRoots({ orcaJournalDbPath: '/tmp/journal.db' })).toBe(true)
    expect(
      supportsNativeScannerRoots({
        claudeProjectsDir: '/tmp/claude',
        codexSessionsDir: '/tmp/codex',
        geminiSessionsDir: '/tmp/gemini',
        antigravityBrainDir: '/tmp/ag-brain',
        antigravityAppHome: '/tmp/home',
        includeAntigravityIdeSessions: true,
        piSessionsDir: '/tmp/pi',
        ompSessionsDir: '/tmp/omp',
        opencodeDbPaths: ['/tmp/opencode.db'],
        orcaJournalDbPath: '/tmp/journal.db',
        wslHomeDirs: [],
        wslOpenCodeReaders: [],
        devinAccountCliDirs: []
      })
    ).toBe(true)
  })
})
