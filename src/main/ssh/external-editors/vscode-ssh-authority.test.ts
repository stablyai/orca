import { describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { resolveVsCodeSshAuthority } from './vscode-ssh-authority'

const MANUAL: SshTarget = {
  id: 'ssh-1',
  label: 'dev',
  configHost: 'dev',
  host: '10.0.0.22',
  port: 2222,
  username: 'ray',
  source: 'manual'
}
const ROUTE = 'hostname 10.0.0.22\nport 2222\nuser ray\n'
const REFUSED = { ok: false, reason: 'ssh-alias-required', host: '10.0.0.22', port: 2222 }

const sshG = (stdout: string) => vi.fn(async () => parseSshGOutput(stdout))

describe('resolveVsCodeSshAuthority for a manual host off port 22', () => {
  it('opens by configHost only when ssh -G routes it to the saved endpoint', async () => {
    await expect(resolveVsCodeSshAuthority(MANUAL, sshG(ROUTE))).resolves.toEqual({
      ok: true,
      authority: 'dev'
    })
    for (const differs of [
      'hostname 10.0.0.23\nport 2222\nuser ray\n',
      'hostname 10.0.0.22\nport 22\nuser ray\n',
      'hostname 10.0.0.22\nport 2222\nuser root\n',
      `${ROUTE}proxyjump bastion\n`
    ]) {
      await expect(resolveVsCodeSshAuthority(MANUAL, sshG(differs))).resolves.toEqual(REFUSED)
    }
    await expect(
      resolveVsCodeSshAuthority(
        { ...MANUAL, jumpHost: 'bastion' },
        sshG(`${ROUTE}proxyjump bastion\n`)
      )
    ).resolves.toEqual({ ok: true, authority: 'dev' })
    await expect(
      resolveVsCodeSshAuthority(MANUAL, async () => {
        throw new Error('ssh -G failed')
      })
    ).resolves.toEqual(REFUSED)
  })

  it('never asks ssh for port 22 or a configHost that only repeats the host', async () => {
    const resolve = sshG(ROUTE)
    await expect(resolveVsCodeSshAuthority({ ...MANUAL, port: 22 }, resolve)).resolves.toEqual({
      ok: true,
      authority: 'ray@10.0.0.22'
    })
    await expect(
      resolveVsCodeSshAuthority({ ...MANUAL, configHost: '10.0.0.22' }, resolve)
    ).resolves.toEqual(REFUSED)
    expect(resolve).not.toHaveBeenCalled()
  })
})
