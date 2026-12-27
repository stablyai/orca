import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshConnection } from '../connection/ssh-connection'
import { SharedLoginPortForwardProvider } from './system-ssh-port-forward-provider'

// A jump host that refuses every new login, with a master that already logged in. A pipe, when made, holds that step.
const FAKE_SSH = `#!/bin/sh
echo "$*" >> "$0.log"
case " $* " in
  *" -G "*) echo 'controlpath /tmp/user%master' ;;
  *" -O check "*) echo "Master running (pid=${process.pid})" >&2 ;;
  *" -O forward "*)
    if [ -p "$0.join" ]; then echo asked > "$0.join"; read -r _ < "$0.join"; fi ;;
  *" -O "*) ;;
  *)
    if [ -f "$0.accepted" ]; then echo 'Timeout, server dev not responding.' >&2
    else echo 'dev@jump: Permission denied (keyboard-interactive).' >&2; fi
    if [ -p "$0.login" ]; then read -r _ < "$0.login"; fi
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

  it('joins on the same port when the refusal comes late, and a close meanwhile leaves nothing', async () => {
    const [login, join] = [`${sshPath}.login`, `${sshPath}.join`]
    execFileSync('mkfifo', [login, join])
    const onUnexpectedClose = vi.fn()
    const conn = connection()
    const forward = await new SharedLoginPortForwardProvider().start(conn, {
      ...request,
      onUnexpectedClose
    })
    await writeFile(login, 'refuse\n')
    await readFile(join)
    expect(forward.isLive?.(conn)).toBe(true)
    const closed = forward.close()
    await writeFile(join, 'added\n')
    await closed

    const spec = `-L 127.0.0.1:${forward.entry.localPort}:localhost:8000`
    expect(masterRequests().slice(-2)).toEqual([
      `-F /dev/null -S /tmp/user%%master -O forward ${spec} -- orca-control-master-forward`,
      `-F /dev/null -S /tmp/user%%master -O cancel ${spec} -- orca-control-master-cancel`
    ])
    expect(onUnexpectedClose).not.toHaveBeenCalled()
  })

  it('reports an accepted login that ends, since a master on the same dead link would drop the forward unreported', async () => {
    const login = `${sshPath}.login`
    execFileSync('mkfifo', [login])
    writeFileSync(`${sshPath}.accepted`, '')
    const closed = Promise.withResolvers<string>()
    await new SharedLoginPortForwardProvider().start(connection(), {
      ...request,
      onUnexpectedClose: (_, reason) => closed.resolve(reason.kind)
    })
    await writeFile(login, 'drop\n')

    expect(await closed.promise).toBe('unexpected-exit')
    expect(masterRequests().filter((line) => line.includes('-O forward'))).toEqual([])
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
