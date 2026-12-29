import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAntigravityUserLaunchArgs } from '../orca-home/antigravity-cli-settings'
import { resolveAntigravityProcessCwd } from './antigravity-process-cwd'
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
const folders: string[] = []

afterEach(async () => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(process, 'platform', originalPlatformDescriptor)
  }
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Antigravity Windows WSL UNC process cwd', () => {
  it('relocates Windows WSL UNC spawn cwds to a local Windows folder while leaving local and POSIX paths untouched', async () => {
    const winEnv = { USERPROFILE: 'C:\\Users\\tester' }
    const winOptions = { platform: 'win32' as const, isDirectory: () => true }
    for (const wslPath of [
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo',
      '\\\\WSL.LOCALHOST\\Ubuntu-24.04\\home\\tester\\repo',
      '\\\\wsl$\\Ubuntu\\home\\tester\\repo',
      '//wsl.localhost/Ubuntu/home/tester/repo',
      '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\tester\\repo',
      '\\\\?\\UNC\\wsl$\\Ubuntu\\home\\tester\\repo'
    ]) {
      expect(await resolveAntigravityProcessCwd(wslPath, winEnv, winOptions)).toBe(
        'C:\\Users\\tester'
      )
    }

    // Case-insensitive Windows env key lookup.
    expect(
      await resolveAntigravityProcessCwd(
        '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo',
        { UserProfile: 'D:\\Profiles\\tester' },
        winOptions
      )
    ).toBe('D:\\Profiles\\tester')

    // Regular Windows paths and non-WSL UNC shares stay unchanged.
    expect(await resolveAntigravityProcessCwd('C:\\work\\repo', winEnv, winOptions)).toBe(
      'C:\\work\\repo'
    )
    expect(
      await resolveAntigravityProcessCwd('\\\\fileserver\\share\\repo', winEnv, winOptions)
    ).toBe('\\\\fileserver\\share\\repo')

    // POSIX hosts never rewrite paths, even literal //wsl.localhost paths.
    for (const platform of ['darwin', 'linux'] as const) {
      expect(await resolveAntigravityProcessCwd('/home/tester/repo', {}, { platform })).toBe(
        '/home/tester/repo'
      )
      expect(
        await resolveAntigravityProcessCwd(
          '//wsl.localhost/Ubuntu/home/tester/repo',
          {},
          { platform }
        )
      ).toBe('//wsl.localhost/Ubuntu/home/tester/repo')
    }
  })

  it('falls back cleanly when USERPROFILE is missing, invalid, WSL UNC, or absent on disk', async () => {
    const wslPath = '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo'

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: '   ', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\drive-home' },
        {
          platform: 'win32',
          homedir: () => 'C:\\Users\\os-home',
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: () => true
        }
      )
    ).toBe('C:\\Users\\drive-home')

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: '\\\\wsl.localhost\\Ubuntu\\home\\tester' },
        {
          platform: 'win32',
          homedir: () => 'C:\\Users\\os-home',
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: () => true
        }
      )
    ).toBe('C:\\Users\\os-home')

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: 'relative\\profile' },
        {
          platform: 'win32',
          homedir: () => {
            throw new Error('no home')
          },
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: () => true
        }
      )
    ).toBe('C:\\Windows\\Temp')

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: 'C:\\Users\\missing' },
        {
          platform: 'win32',
          homedir: () => 'C:\\Users\\also-missing',
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: async (dir) => dir === 'C:\\Windows\\Temp'
        }
      )
    ).toBe('C:\\Windows\\Temp')
  })

  it('resolves relative --add-dir and --log-file against the WSL workspace when agy.exe spawns elsewhere', () => {
    const wslPath = '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo'
    expect(
      resolveAntigravityUserLaunchArgs(
        [
          '--add-dir',
          '../shared',
          '--add-dir',
          '/home/tester/other',
          '--add-dir',
          'C:\\local\\extra',
          '--log-file',
          './agy.log'
        ],
        'C:\\Users\\tester',
        'win32',
        wslPath
      )
    ).toEqual([
      '--add-dir',
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\shared',
      '--add-dir',
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\other',
      '--add-dir',
      'C:\\local\\extra',
      '--log-file',
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo\\agy.log'
    ])

    // Regular Windows and POSIX workspaces keep relative flags untouched.
    expect(
      resolveAntigravityUserLaunchArgs(
        ['--add-dir', '../shared', '--log-file', './agy.log'],
        'C:\\Users\\tester',
        'win32',
        'C:\\work\\repo'
      )
    ).toEqual(['--add-dir', '../shared', '--log-file', './agy.log'])
  })
})
