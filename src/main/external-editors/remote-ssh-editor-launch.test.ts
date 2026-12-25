import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../shared/remote-runtime/ssh/ssh-types'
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

// The wrapper pins real OpenSSH to a temporary config; a shell script cannot stand in for ssh.exe.
describe.skipIf(process.platform === 'win32')('manual SSH host off port 22 in VS Code', () => {
  let home = ''

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-editor-ssh-'))
    mkdirSync(join(home, '.ssh'))
    const wrapper = join(home, 'ssh')
    writeFileSync(wrapper, `#!/bin/sh\nexec ssh -F '${join(home, '.ssh', 'config')}' "$@"\n`)
    chmodSync(wrapper, 0o755)
    vi.stubEnv('HOME', home)
    vi.stubEnv('ORCA_SYSTEM_SSH_PATH', wrapper)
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
    // Quoted tokens and %n expand differently in ssh2, but the editor only runs OpenSSH.
    const proxyCommand = `sh -c "relay --target %h --via %n 'port=%p'"`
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
    expect(
      await open(`${DEV_BOX}  User alice\n  ProxyCommand sh -c "relay a %h"\n`, {
        proxyCommand: 'sh -c "relay b %h"'
      })
    ).toEqual(REFUSED)
  })
})
