import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getRemoteSshEditorKind,
  isRemoteSshEditorCommand
} from '../../shared/editor/launch/remote-ssh-editor-launcher'
import { findBundledEditorCli } from './editor-bundled-cli-paths'
import { resolveExternalEditorLaunchSpec } from './external-editor-launch'
import { resolveRemoteSshEditorLaunchSpec } from './remote-ssh-editor-launch'

const SSH_TARGET = {
  id: 'ssh-1',
  label: 'dev',
  host: 'dev.example.com',
  port: 22,
  username: 'alice'
}

describe('home-relative editor launcher', () => {
  it('resolves a home-relative Zed launcher locally even for an SSH workspace', () => {
    const command = '~/.local/bin/zed'
    const spawnCmd = join(homedir(), '.local', 'bin', 'zed')

    expect(resolveExternalEditorLaunchSpec(command, '/repo')).toMatchObject({
      kind: 'executable',
      spawnCmd,
      spawnArgs: ['/repo']
    })
    expect(resolveRemoteSshEditorLaunchSpec(command, '/repo', SSH_TARGET)).toMatchObject({
      ok: true,
      launchSpec: { spawnCmd, spawnArgs: ['ssh://alice@dev.example.com:22/repo'] }
    })
  })
})

describe('bundled Zed CLI fallback', () => {
  it('finds every macOS Zed channel bundle and keeps it a Zed remote-SSH launcher', () => {
    for (const root of ['/Applications', `${homedir()}/Applications`]) {
      for (const app of ['Zed.app', 'Zed Preview.app', 'Zed Nightly.app']) {
        const bundleCli = `${root}/${app}/Contents/MacOS/cli`
        const found = findBundledEditorCli('zed', 'darwin', (path) => path === bundleCli)

        expect(found).toBe(bundleCli)
        expect(getRemoteSshEditorKind(bundleCli)).toBe('zed')
      }
    }
    expect(findBundledEditorCli('zed', 'linux', () => true)).toBeNull()
  })
})

describe('bundled Cursor and Grok Build CLI fallback', () => {
  it('resolves Cursor.app and Grok Build.app shims with expected precedence and platform guards', () => {
    const userGrokShim = `${homedir()}/Applications/Grok Build.app/Contents/Resources/app/bin/grok-build`
    const userCursorShim = `${homedir()}/Applications/Cursor.app/Contents/Resources/app/bin/cursor`
    const systemGrokCursor = '/Applications/Grok Build.app/Contents/Resources/app/bin/cursor'
    const systemGrokCode = '/Applications/Grok Build.app/Contents/Resources/app/bin/code'

    expect(findBundledEditorCli('cursor', 'darwin', (path) => path === userGrokShim)).toBe(
      userGrokShim
    )
    expect(findBundledEditorCli('cursor', 'darwin', (path) => path === systemGrokCode)).toBe(
      systemGrokCode
    )
    expect(findBundledEditorCli('grok-build', 'darwin', (path) => path === userGrokShim)).toBe(
      userGrokShim
    )
    // Prefer Cursor.app for `cursor` when both exist, and keep `grok-build` scoped to Grok Build.app.
    expect(
      findBundledEditorCli(
        'cursor',
        'darwin',
        (path) => path === userCursorShim || path === systemGrokCursor
      )
    ).toBe(userCursorShim)
    expect(
      findBundledEditorCli(
        'grok-build',
        'darwin',
        (path) => path === '/Applications/Cursor.app/Contents/Resources/app/bin/cursor'
      )
    ).toBeNull()
    expect(findBundledEditorCli('cursor', 'linux', () => true)).toBeNull()
    expect(findBundledEditorCli('grok-build', 'linux', () => true)).toBeNull()
  })

  it('launches Grok Build bundle shims as Cursor for local and remote-SSH workspaces', () => {
    const grokCode = '/Applications/Grok Build.app/Contents/Resources/app/bin/code'
    const grokBuild = '/Applications/Grok Build.app/Contents/Resources/app/bin/grok-build'
    const vscodeCode = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'

    expect(
      resolveExternalEditorLaunchSpec(grokCode, '/repo', {
        platform: 'darwin',
        fileExists: (path) => path === grokCode
      })
    ).toMatchObject({
      kind: 'executable',
      spawnCmd: grokCode,
      spawnArgs: ['--new-window', '/repo']
    })

    expect(
      resolveExternalEditorLaunchSpec(vscodeCode, '/repo', {
        platform: 'darwin',
        fileExists: (path) => path === vscodeCode
      })
    ).toMatchObject({
      kind: 'executable',
      spawnCmd: vscodeCode,
      spawnArgs: ['/repo']
    })

    expect(
      resolveRemoteSshEditorLaunchSpec(grokBuild, '/remote/ws', SSH_TARGET, {
        platform: 'darwin',
        fileExists: (path) => path === grokBuild
      })
    ).toEqual({
      ok: true,
      launchSpec: {
        kind: 'executable',
        hideWindowsConsole: true,
        spawnCmd: grokBuild,
        spawnArgs: ['--new-window', '--remote', 'ssh-remote+alice@dev.example.com', '/remote/ws']
      }
    })
    expect(isRemoteSshEditorCommand('grok-build')).toBe(true)
    expect(isRemoteSshEditorCommand(grokBuild)).toBe(true)
  })
})
