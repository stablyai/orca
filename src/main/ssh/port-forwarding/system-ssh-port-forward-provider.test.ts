import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SshConnection } from '../connection/ssh-connection'
import { SharedLoginPortForwardProvider } from './system-ssh-port-forward-provider'

// A jump host that refuses every new login, with a master that already logged in.
const FAKE_SSH = `#!/bin/sh
echo "$*" >> "$0.log"
case " $* " in
  *" -G "*) echo 'controlpath /tmp/user%master' ;;
  *" -O check "*) echo "Master running (pid=${process.pid})" >&2 ;;
  *" -O "*) ;;
  *)
    echo 'dev@jump: Permission denied (keyboard-interactive).' >&2
    echo 'Connection closed by UNKNOWN port 65535' >&2
    exit 255 ;;
esac
`

describe.skipIf(process.platform === 'win32')('a host that refuses a second SSH login', () => {
  let folder: string
  let sshPath: string

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'orca-muxed-forward-'))
    sshPath = join(folder, 'ssh')
    writeFileSync(sshPath, FAKE_SSH, { mode: 0o755 })
  })

  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  const connection = () => {
    const stub: Pick<SshConnection, 'getTarget' | 'getSystemSshBuildArgsOptions'> = {
      getTarget: () => ({ id: 'host', label: 'host', host: 'host', port: 22, username: 'dev' }),
      getSystemSshBuildArgsOptions: () => ({ sshPath })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub has every SshConnection method start() calls
    return stub as SshConnection
  }
  const request = {
    id: 'pf-1',
    connectionId: 'host',
    localHost: '127.0.0.1' as const,
    localPort: 0,
    remoteHost: 'localhost',
    remotePort: 8000
  }
  const masterRequests = () =>
    readFileSync(`${sshPath}.log`, 'utf8')
      .split('\n')
      .filter((line) => line.includes(' -O '))

  it('leaves no forward behind on the master it joined, and touches no other', async () => {
    const forward = await new SharedLoginPortForwardProvider().start(connection(), request)
    await forward.close()

    const spec = `-L 127.0.0.1:${forward.entry.localPort}:localhost:8000`
    expect(masterRequests()).toEqual([
      '-F /dev/null -S /tmp/user%%master -O check -- orca-control-master-check',
      `-F /dev/null -S /tmp/user%%master -O forward ${spec} -- orca-control-master-forward`,
      `-F /dev/null -S /tmp/user%%master -O cancel ${spec} -- orca-control-master-cancel`
    ])
  })

  it('never cancels a forward the master may hold for the user on a busy port', async () => {
    const holder = createServer()
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
    try {
      const address = holder.address()
      const localPort = typeof address === 'object' && address ? address.port : 0
      await expect(
        new SharedLoginPortForwardProvider().start(connection(), { ...request, localPort })
      ).rejects.toMatchObject({ cause: 'EADDRINUSE' })
      expect(masterRequests().filter((line) => line.includes('-O cancel'))).toEqual([])
    } finally {
      holder.close()
    }
  })
})
