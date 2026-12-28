import { describe, expect, it } from 'vitest'
import { isRemoteSshEditorCommand } from '#shared/editor/launch/remote-ssh-editor-launcher'
import {
  resolveExternalEditorExecutable,
  resolveExternalEditorLaunchSpec
} from './external-editor-launch'

const POSIX_HOME = '/Users/dev'
const SPACED_POSIX_HOME = '/Users/John Smith'
const WINDOWS_HOME = 'C:\\Users\\dev'

describe('external editor tilde launcher paths', () => {
  it('expands quoted and spaced ~/ paths directly instead of sending them through a shell', () => {
    const vscodeCli = `${POSIX_HOME}/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code`
    const cursorCli = `${POSIX_HOME}/bin/cursor`

    expect(
      resolveExternalEditorLaunchSpec(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"',
        '/tmp/repo',
        { platform: 'darwin', homePath: POSIX_HOME, fileExists: () => false }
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
        { platform: 'darwin', homePath: POSIX_HOME, fileExists: () => false }
      )
    ).toBe(vscodeCli)

    expect(
      resolveExternalEditorLaunchSpec(
        '~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
        '/tmp/repo',
        {
          platform: 'darwin',
          homePath: POSIX_HOME,
          fileExists: (candidate) => candidate === vscodeCli
        }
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
        homePath: POSIX_HOME,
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
        homePath: POSIX_HOME,
        fileExists: () => false
      })
    ).toBe(cursorCli)

    expect(
      resolveExternalEditorExecutable('~/bin/cursor', {
        platform: 'darwin',
        homePath: SPACED_POSIX_HOME,
        fileExists: () => false
      })
    ).toBe(`${SPACED_POSIX_HOME}/bin/cursor`)
  })

  it('expands quoted ~/ launcher paths on Windows and keeps ~/ commands with arguments on the shell path', () => {
    const winCode = `${WINDOWS_HOME}\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd`

    expect(
      resolveExternalEditorLaunchSpec(
        '"~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd"',
        'C:\\repo',
        { platform: 'win32', homePath: WINDOWS_HOME, fileExists: () => false }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: winCode,
      spawnArgs: ['C:\\repo']
    })

    expect(
      resolveExternalEditorLaunchSpec(
        '~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd',
        'C:\\repo',
        {
          platform: 'win32',
          homePath: WINDOWS_HOME,
          fileExists: (candidate) => candidate === winCode
        }
      )
    ).toEqual({
      kind: 'executable',
      hideWindowsConsole: true,
      spawnCmd: winCode,
      spawnArgs: ['C:\\repo']
    })

    expect(
      resolveExternalEditorLaunchSpec('~/bin/code.cmd --wait C:\\tmp\\test.exe', 'C:\\repo', {
        platform: 'win32',
        homePath: WINDOWS_HOME,
        fileExists: () => false
      })
    ).toEqual(
      expect.objectContaining({
        kind: 'shell',
        spawnArgs: [
          '/d',
          '/v:off',
          '/s',
          '/c',
          '""%USERPROFILE%/bin/code.cmd" --wait C:\\tmp\\test.exe C:\\repo"'
        ]
      })
    )

    expect(
      resolveExternalEditorLaunchSpec('~/bin/my-editor --wait', '/tmp/repo', {
        platform: 'darwin',
        homePath: POSIX_HOME,
        fileExists: () => false
      })
    ).toEqual({
      kind: 'shell',
      hideWindowsConsole: true,
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', '~/bin/my-editor --wait /tmp/repo']
    })
  })

  it.each([
    ['darwin', '"~/My App/code" --wait', '~/"My App/code" --wait /repo'],
    ['darwin', "'~/My App/code' --wait", "~/'My App/code' --wait /repo"],
    ['win32', '"~\\My App\\code.cmd" --wait', '""%USERPROFILE%\\My App\\code.cmd" --wait /repo"']
  ] as const)('lets the %s shell expand ~ in %s', (platform, command, shellCommand) => {
    const { spawnArgs } = resolveExternalEditorLaunchSpec(command, '/repo', {
      platform,
      fileExists: () => false
    })
    expect(spawnArgs.at(-1)).toBe(shellCommand)
  })

  it('recognizes quoted and spaced ~/ paths in the Remote SSH capability check', () => {
    expect(
      isRemoteSshEditorCommand(
        '"~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"'
      )
    ).toBe(true)
    expect(
      isRemoteSshEditorCommand(
        '~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
      )
    ).toBe(true)
    expect(
      isRemoteSshEditorCommand('"~/AppData/Local/Programs/Microsoft VS Code/bin/code.cmd"')
    ).toBe(true)
    expect(isRemoteSshEditorCommand('"~/Applications/Zed Preview.app/Contents/MacOS/cli"')).toBe(
      true
    )
    expect(isRemoteSshEditorCommand('~/bin/code --wait')).toBe(false)
    expect(
      isRemoteSshEditorCommand('"~/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl"')
    ).toBe(false)
  })
})
