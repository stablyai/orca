import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { resolveZedSshUrl } from '../ssh/external-editors/zed-ssh-url'
import { resolveRemoteSshEditorLaunchSpec } from './remote-ssh-editor-launch'

const CODE = '/opt/editor/bin/code'
const MANUAL: SshTarget = {
  id: 'ssh-1',
  label: 'dev-box',
  configHost: 'dev-box',
  host: '192.0.2.10',
  port: 2222,
  username: 'alice',
  source: 'manual'
}
const DEV_BOX = 'Host dev-box\n  HostName 192.0.2.10\n  Port 2222\n'
const REFUSED = { ok: false, reason: 'ssh-alias-required', host: '192.0.2.10', port: 2222 }

it('adds a slash only to dotted SSH folders in VS Code and Cursor', async () => {
  const target: SshTarget = { ...MANUAL, source: 'ssh-config' }
  const args = async (command: string, path: string, targetIsDirectory?: boolean) => {
    const result = await resolveRemoteSshEditorLaunchSpec(command, path, target, {
      platform: 'linux',
      targetIsDirectory
    })
    return result.ok ? result.launchSpec.spawnArgs : result
  }
  const remote = ['--remote', 'ssh-remote+dev-box']
  const cursor = '/opt/editor/bin/cursor'
  expect(await args(CODE, '/home/me/next.js', true)).toEqual([...remote, '/home/me/next.js/'])
  expect(await args(CODE, '/home/me/next.js', false)).toEqual([...remote, '/home/me/next.js'])
  expect(await args(CODE, '/home/me/next.js')).toEqual([...remote, '/home/me/next.js'])
  expect(await args(cursor, '/home/me/example.com', true)).toEqual([
    '--new-window',
    ...remote,
    '/home/me/example.com/'
  ])
  expect(await args(cursor, '/home/me/example.com', false)).toEqual([
    '--new-window',
    ...remote,
    '/home/me/example.com'
  ])
  expect(await args(CODE, '/srv/app', true)).toEqual([...remote, '/srv/app'])
  expect(await args(CODE, '/srv/next.js/app', true)).toEqual([...remote, '/srv/next.js/app'])
  expect(await args(CODE, 'C:\\next.js\\app', true)).toEqual([...remote, 'C:\\next.js\\app/'])
  const windowsFolder = 'C:\\src\\next.js\\'
  expect(await args(CODE, windowsFolder, true)).toEqual([...remote, `${windowsFolder}/`])
  expect(await args(CODE, '/srv/app.js/', true)).toEqual([...remote, '/srv/app.js/'])
  expect(await args('/opt/editor/bin/zed', '/home/me/next.js', true)).toEqual([
    'ssh://dev-box/home/me/next.js'
  ])
})

it('uses --goto only for extensionless SSH files in VS Code and Cursor', async () => {
  const target: SshTarget = { ...MANUAL, source: 'ssh-config' }
  const args = async (command: string, path: string, targetIsDirectory?: boolean) => {
    const result = await resolveRemoteSshEditorLaunchSpec(command, path, target, {
      platform: 'linux',
      targetIsDirectory
    })
    return result.ok ? result.launchSpec.spawnArgs : result
  }
  const remote = ['--remote', 'ssh-remote+dev-box']
  const cursor = '/opt/editor/bin/cursor'
  expect(await args(CODE, '/home/me/Makefile', false)).toEqual([
    ...remote,
    '--goto',
    '/home/me/Makefile'
  ])
  expect(await args(cursor, '/home/me/Dockerfile', false)).toEqual([
    '--new-window',
    ...remote,
    '--goto',
    '/home/me/Dockerfile'
  ])
  // Windows SSH drive prefixes stay intact in VS Code's --goto parser, while other colons can be misread as :line.
  expect(await args(CODE, 'C:\\repo\\Makefile', false)).toEqual([
    ...remote,
    '--goto',
    'C:\\repo\\Makefile'
  ])
  expect(await args(CODE, 'C:/repo/Makefile', false)).toEqual([
    ...remote,
    '--goto',
    'C:/repo/Makefile'
  ])
  expect(await args(CODE, '/home/me/notes:1', false)).toEqual([...remote, '/home/me/notes:1'])
  expect(await args(CODE, 'C:\\repo\\notes:1', false)).toEqual([...remote, 'C:\\repo\\notes:1'])
  // Dotted files, folders, and unknown targets keep the plain path.
  expect(await args(CODE, '/home/me/index.ts', false)).toEqual([...remote, '/home/me/index.ts'])
  expect(await args(CODE, '/home/me/Makefile', true)).toEqual([...remote, '/home/me/Makefile'])
  expect(await args(CODE, '/home/me/Makefile')).toEqual([...remote, '/home/me/Makefile'])
  expect(await args('/opt/editor/bin/zed', '/home/me/Makefile', false)).toEqual([
    'ssh://dev-box/home/me/Makefile'
  ])
})

it('lets Zed inherit the configured SSH port unless the manual port is explicit', () => {
  const target = { ...MANUAL, configHost: MANUAL.host, port: 22 }
  expect(resolveZedSshUrl(target, '/srv/app')).toEqual({
    ok: true,
    url: 'ssh://alice@192.0.2.10/srv/app'
  })
  expect(resolveZedSshUrl({ ...target, portPinned: true }, '/srv/app')).toEqual({
    ok: true,
    url: 'ssh://alice@192.0.2.10:22/srv/app'
  })
  // Orca looks up the alias's port, Zed the address's.
  expect(resolveZedSshUrl({ ...target, configHost: 'dev-box' }, '/srv/app')).toEqual({
    ok: true,
    url: 'ssh://alice@192.0.2.10:22/srv/app'
  })
})

// The wrapper pins real OpenSSH to a temporary config; a shell script cannot stand in for ssh.exe.
describe.skipIf(process.platform === 'win32')('manual SSH host off port 22 in VS Code', () => {
  let home = ''

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-editor-ssh-'))
    mkdirSync(join(home, '.ssh'))
    const wrapper = join(home, 'ssh')
    writeFileSync(
      wrapper,
      `#!/bin/sh\nPATH=${quotePosixShell(process.env.PATH ?? '')}\nexec ssh -F ${quotePosixShell(join(home, '.ssh', 'config'))} "$@"\n`
    )
    chmodSync(wrapper, 0o755)
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', `${home}${delimiter}${process.env.PATH}`)
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })

  const open = async (sshConfig: string, target: Partial<SshTarget> = {}) => {
    writeFileSync(join(home, '.ssh', 'config'), sshConfig)
    const result = await resolveRemoteSshEditorLaunchSpec(
      CODE,
      '/srv/app',
      { ...MANUAL, ...target },
      { platform: 'linux', fileExists: (path) => path === CODE }
    )
    return result.ok ? result.launchSpec : result
  }
  const OPENED = expect.objectContaining({
    spawnArgs: ['--remote', 'ssh-remote+dev-box', '/srv/app']
  })

  it('opens by the saved Host when it reaches the same machine', async () => {
    expect(await open(`${DEV_BOX}  User alice\n`)).toEqual(OPENED)
    expect(await open(`${DEV_BOX}  User alice\n  ProxyJump hop\n`, { jumpHost: 'hop' })).toEqual(
      OPENED
    )
    const proxyCommand = 'relay --target=%h --port %p --user %r'
    expect(
      await open(`${DEV_BOX}  User alice\n  ProxyCommand ${proxyCommand}\n`, { proxyCommand })
    ).toEqual(OPENED)
    // The key Orca offers may differ; only the route decides.
    expect(
      await open(`${DEV_BOX}  User alice\n  IdentityFile /keys/a\n  IdentitiesOnly yes\n`, {
        identityFile: '/keys/b',
        identitiesOnly: true
      })
    ).toEqual(OPENED)
    // A synced Host without User is saved with a blank username.
    expect(await open(DEV_BOX, { username: '' })).toEqual(OPENED)
  })

  it('refuses when the Host reaches anything else or cannot be resolved', async () => {
    for (const config of [
      'Host dev-box\n  HostName 192.0.2.11\n  Port 2222\n  User alice\n',
      'Host dev-box\n  HostName 192.0.2.10\n  Port 2200\n  User alice\n',
      `${DEV_BOX}  User root\n`,
      'Host other\n  HostName 192.0.2.10\n  Port 2222\n  User alice\n',
      `${DEV_BOX}  User alice\n  NotAnOption yes\n`
    ]) {
      expect(await open(config)).toEqual(REFUSED)
    }
    expect(await open(`${DEV_BOX}  User alice\n  ProxyJump hop\n`, { jumpHost: 'other' })).toEqual(
      REFUSED
    )
    expect(await open(`${DEV_BOX}  User alice\n`, { jumpHost: 'hop' })).toEqual(REFUSED)
    // Orca's ssh2 connection runs these differently from the editor's OpenSSH.
    for (const proxyCommand of ['relay %n', 'relay 100%%', 'relay "to %h"', 'relay $NET%h']) {
      expect(
        await open(`${DEV_BOX}  User alice\n  ProxyCommand ${proxyCommand}\n`, { proxyCommand })
      ).toEqual(REFUSED)
    }
    // OpenSSH's shell expands the `*`, Orca's ssh2 connection does not; some ssh builds reject a backslash here.
    const username = 'svc*'
    const shellUser = `${DEV_BOX}  User ${username}\n`
    expect(
      await open(`${shellUser}  ProxyCommand relay %h\n`, { username, proxyCommand: 'relay %h' })
    ).toEqual(OPENED)
    expect(
      await open(`${shellUser}  ProxyCommand relay %r\n`, { username, proxyCommand: 'relay %r' })
    ).toEqual(REFUSED)
    const jumpHost = 'svc*@hop'
    expect(await open(`${DEV_BOX}  User alice\n  ProxyJump ${jumpHost}\n`, { jumpHost })).toEqual(
      REFUSED
    )
  })

  it('never sends an edited port of 22 to another port from the config', async () => {
    const edited = { port: 22, portPinned: true } as const
    const anyHost = 'Host *\n  Port 2222\n'
    expect(await open(anyHost, edited)).toEqual({ ...REFUSED, port: 22 })
    expect(
      await open(`Host dev-box\n  HostName 192.0.2.10\n  Port 22\n  User alice\n${anyHost}`, edited)
    ).toEqual(OPENED)
    expect(await open('', edited)).toEqual(
      expect.objectContaining({
        spawnArgs: ['--remote', 'ssh-remote+alice@192.0.2.10', '/srv/app']
      })
    )
  })

  it('follows the port and proxy of the saved Host from an unedited port of 22', async () => {
    const unedited = { port: 22 } as const
    const address = expect.objectContaining({
      spawnArgs: ['--remote', 'ssh-remote+alice@192.0.2.10', '/srv/app']
    })
    const proxied = 'Host dev-box\n  HostName 192.0.2.10\n  User alice\n  ProxyJump hop\n'
    expect(await open(`${DEV_BOX}  User alice\n`, unedited)).toEqual(OPENED)
    expect(await open(proxied, unedited)).toEqual(OPENED)
    expect(await open(proxied, { ...unedited, jumpHost: 'hop' })).toEqual(OPENED)
    // Behind a proxy Orca dials the Host itself, so its new HostName wins over the saved address.
    const moved = 'Host dev-box\n  HostName 192.0.2.11\n  User alice\nHost *\n  ProxyJump hop\n'
    expect(await open(moved, unedited)).toEqual(OPENED)
    expect(await open(moved, { ...unedited, hostPinned: true })).toEqual(address)
    expect(await open('Host dev-box\n  HostName 192.0.2.10\n  User root\n', unedited)).toEqual(
      address
    )
    expect(await open('', { ...unedited, jumpHost: 'hop' })).toEqual(address)
    // Both reach the machine, but the Host would force its own key.
    const oldKey =
      'Host dev-box\n  HostName 192.0.2.10\n  User alice\n  IdentityFile /keys/old\n  IdentitiesOnly yes\n'
    expect(await open(oldKey, { ...unedited, identityFile: '/keys/new' })).toEqual(address)
  })

  it('refuses when Orca uses an ssh override the editor does not', async () => {
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', join(home, 'ssh'))
    expect(await open(`${DEV_BOX}  User alice\n`)).toEqual(REFUSED)
  })
})
