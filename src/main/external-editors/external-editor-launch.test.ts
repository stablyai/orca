import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolveExternalEditorExecutable,
  resolveExternalEditorLaunchSpec
} from './external-editor-launch'

describe('external editor tilde launcher paths', () => {
  it('expands quoted and spaced ~/ paths directly instead of sending them through a shell', () => {
    const home = homedir()
    const vscodeCli = posix.join(
      home,
      'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
    )
    const cursorCli = posix.join(home, 'bin/cursor')

    expect(
      resolveExternalEditorLaunchSpec(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"',
        '/tmp/repo',
        { platform: 'darwin', fileExists: () => false }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: vscodeCli,
      spawnArgs: ['/tmp/repo']
    })

    expect(
      resolveExternalEditorExecutable(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"',
        { platform: 'darwin', fileExists: () => false }
      )
    ).toBe(vscodeCli)

    expect(
      resolveExternalEditorLaunchSpec(
        '~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
        '/tmp/repo',
        { platform: 'darwin', fileExists: (candidate) => candidate === vscodeCli }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: vscodeCli,
      spawnArgs: ['/tmp/repo']
    })

    expect(
      resolveExternalEditorLaunchSpec('"~/bin/cursor"', '/tmp/repo', {
        platform: 'darwin',
        fileExists: () => false
      })
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: cursorCli,
      spawnArgs: ['--new-window', '/tmp/repo']
    })

    expect(
      resolveExternalEditorExecutable('"~/bin/cursor"', {
        platform: 'darwin',
        fileExists: () => false
      })
    ).toBe(cursorCli)
  })

  it('expands quoted ~/ launcher paths on Windows and keeps compound ~/ shell commands as shell specs', () => {
    const winCode = win32.join(
      homedir(),
      'AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd'
    )

    expect(
      resolveExternalEditorLaunchSpec(
        '"~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd"',
        'C:\\repo',
        { platform: 'win32', fileExists: () => false }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: winCode,
      spawnArgs: ['C:\\repo']
    })

    expect(
      resolveExternalEditorLaunchSpec('~/bin/my-editor --wait', '/tmp/repo', {
        platform: 'darwin',
        fileExists: () => false
      })
    ).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', '~/bin/my-editor --wait /tmp/repo']
    })
  })
})
