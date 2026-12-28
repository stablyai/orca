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
  let basePath = ''

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-editor-ssh-'))
    basePath = process.env.PATH ?? ''
    mkdirSync(join(home, '.ssh'))
    const wrapper = join(home, 'ssh')
    writeFileSync(
      wrapper,
      `#!/bin/sh\nPATH=${quotePosixShell(basePath)}\nexec ssh -F ${quotePosixShell(join(home, '.ssh', 'config'))} "$@"\n`
    )
    chmodSync(wrapper, 0o755)
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', `${home}${delimiter}${basePath}`)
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

  it('refuses when Orca uses an ssh override the editor does not', async () => {
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', join(home, 'ssh'))
    expect(await open(`${DEV_BOX}  User alice\n`)).toEqual(REFUSED)
  })

  it('uses the saved Host or refuses when an unedited port 22 host inherits another port from its alias', async () => {
    const relabeled = { port: 22 } as const
    expect(await open(`${DEV_BOX}  User alice\n`, relabeled)).toEqual(OPENED)
    expect(await open(`${DEV_BOX}  User root\n`, relabeled)).toEqual(REFUSED)
    expect(
      await open(
        'Host dev-box\n  HostName 192.0.2.10\n  Port 22\n  User alice\nHost *\n  Port 2222\n',
        relabeled
      )
    ).toEqual(OPENED)
    // A Host that only sets a different User still lets alice@192.0.2.10 reach port 22 directly.
    expect(await open('Host dev-box\n  HostName 192.0.2.10\n  User root\n', relabeled)).toEqual(
      expect.objectContaining({
        spawnArgs: ['--remote', 'ssh-remote+alice@192.0.2.10', '/srv/app']
      })
    )
    // Failing direct probes must fail closed when a distinct alias could set another port or proxy.
    expect(await open(`${DEV_BOX}  User alice\n  NotAnOption yes\n`, relabeled)).toEqual({
      ...REFUSED,
      port: 22
    })
    const wrapper = join(home, 'ssh')
    writeFileSync(
      wrapper,
      `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "alice@192.0.2.10" ]; then exit 255; fi\ndone\nPATH=${quotePosixShell(basePath)}\nexec ssh -F ${quotePosixShell(join(home, '.ssh', 'config'))} "$@"\n`
    )
    chmodSync(wrapper, 0o755)
    expect(await open(`${DEV_BOX}  User alice\n`, relabeled)).toEqual(OPENED)
    expect(await open(`${DEV_BOX}  User root\n`, relabeled)).toEqual(REFUSED)
  })

  it('keeps proxy routing on port 22 hosts instead of bypassing jump hosts or proxy commands', async () => {
    const port22 = { port: 22 } as const
    expect(
      await open('Host dev-box\n  HostName 192.0.2.10\n  User alice\n  ProxyJump hop\n', {
        ...port22,
        jumpHost: 'hop'
      })
    ).toEqual(OPENED)
    expect(
      await open('Host dev-box\n  HostName 192.0.2.10\n  User alice\n  ProxyJump hop\n', port22)
    ).toEqual(OPENED)
    expect(
      await open(
        'Host dev-box\n  HostName 192.0.2.10\n  User alice\n  ProxyCommand relay %h %p\n',
        { ...port22, proxyCommand: 'relay %h %p' }
      )
    ).toEqual(OPENED)
    expect(await open('', { ...port22, configHost: MANUAL.host, jumpHost: 'hop' })).toEqual({
      ...REFUSED,
      port: 22
    })
    expect(
      await open('Host 192.0.2.10\n  ProxyJump hop\n', {
        ...port22,
        configHost: MANUAL.host,
        jumpHost: 'hop'
      })
    ).toEqual(
      expect.objectContaining({
        spawnArgs: ['--remote', 'ssh-remote+alice@192.0.2.10', '/srv/app']
      })
    )
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', join(home, 'ssh'))
    expect(
      await open('Host 192.0.2.10\n  ProxyJump hop\n', {
        ...port22,
        configHost: MANUAL.host,
        jumpHost: 'hop'
      })
    ).toEqual({ ...REFUSED, port: 22 })
  })
})
