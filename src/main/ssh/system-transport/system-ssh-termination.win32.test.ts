import { spawn } from 'node:child_process'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../windows/windows-process-table'
import {
  windowsProcessDescendants,
  type WindowsProcessIdentity
} from '../../windows/windows-process-tree-identity'
import { pendingSystemSshProxySweeps, terminateSystemSsh } from './system-ssh-termination'

const running = (rows: readonly WindowsProcessIdentityRow[], hops: WindowsProcessIdentity[]) =>
  hops.filter((hop) => rows.some((row) => row.pid === hop.pid && row.creationTimeMs === hop.born))

describe.skipIf(process.platform !== 'win32')('terminateSystemSsh on Windows', () => {
  let hops: WindowsProcessIdentity[] = []

  afterEach(async () => {
    for (const { pid } of running(await readWindowsProcessIdentityTableFresh(), hops)) {
      process.kill(pid)
    }
  })

  it('ends every proxy hop that TerminateProcess leaves behind', async () => {
    // cmd stands in for ssh, and its nested cmd and ping for two ProxyJump hops. Not node: its children die with it.
    const proc = spawn(
      windowsSystem32Binary('cmd.exe'),
      ['/d', '/c', 'cmd.exe /d /c ping.exe -n 120 127.0.0.1'],
      { stdio: 'ignore', windowsHide: true }
    )
    const born = readWindowsProcessCreationTime(proc.pid!)!
    await vi.waitFor(
      async () => {
        const rows = await readWindowsProcessIdentityTableFresh()
        hops = windowsProcessDescendants(rows, { pid: proc.pid!, born }, true) ?? []
        const names = rows.filter((row) => running([row], hops).length > 0).map((row) => row.name)
        expect(names.map((name) => name.toLowerCase())).toEqual(
          expect.arrayContaining(['cmd.exe', 'ping.exe'])
        )
      },
      { timeout: 10_000, interval: 50 }
    )

    terminateSystemSsh(proc)
    await Promise.all(pendingSystemSshProxySweeps())

    await vi.waitFor(async () => {
      expect(running(await readWindowsProcessIdentityTableFresh(), hops)).toEqual([])
    })
  })
})
