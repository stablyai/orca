// Run the real stop and liveness scripts in /bin/sh against an incumbent that died before readiness (#52171).
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'

vi.mock('../../ssh/remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) =>
    execFileSync('/bin/sh', ['-c', String(command)], { encoding: 'utf8' })
}))

import { stopTransactionIncumbent } from './orcad-transaction-incumbent'
import { stopOrcadSlot, type OrcadSlotOptions } from './orcad-recovery-slot'
import { ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME } from '../install/orcad-remote-host-support'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
let root = ''
let remoteDir = ''

function options(): OrcadSlotOptions {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked execCommand never reads the transport.
    conn: {} as OrcadHostTransport,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: root,
    nodePath: process.execPath,
    userDataDir: join(root, '.orca'),
    bindHost: '127.0.0.1',
    port: 0
  }
}

/** A PID that named a process which has since exited, as the self-update left on the host. */
function deadPid(): string {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
    encoding: 'utf8'
  })
  return child.stdout.trim()
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orcad-dead-incumbent-'))
  remoteDir = join(root, '.orca-remote', 'orcad-0.1.0+old')
  mkdirSync(remoteDir, { recursive: true })
  writeFileSync(join(remoteDir, ORCAD_PID_FILENAME), `${deadPid()}\n`)
  writeFileSync(join(remoteDir, ORCAD_READINESS_FILENAME), '')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describeOnPosix('stopping an incumbent with a dead PID and zero-byte readiness', () => {
  it('cannot prove exit from the stop alone', async () => {
    expect(await stopOrcadSlot(options(), remoteDir, false)).toBe('unknown')
  })

  it('counts as stopped once liveness proves the PID dead', async () => {
    const lock = { retainOnError: vi.fn(), retain: vi.fn(), recovered: vi.fn() }
    const stopped = await stopTransactionIncumbent(
      options(),
      { version: '0.1.0+old', remoteDir, buildHash: 'unused' },
      lock
    )
    expect(stopped).toBeNull()
    expect(lock.retain).not.toHaveBeenCalled()
  })
})
