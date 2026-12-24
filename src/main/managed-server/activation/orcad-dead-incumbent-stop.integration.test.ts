// Run the real stop and liveness scripts in /bin/sh against an incumbent that died before readiness (#52171).
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'

vi.mock('../../ssh/remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) =>
    execFileSync('/bin/sh', ['-c', String(command)], { encoding: 'utf8' })
}))

import {
  resolveTransactionIncumbent,
  restartAfterSnapshotFailure,
  restoreAfterRejectedCandidate,
  stopTransactionIncumbent
} from './orcad-transaction-incumbent'
import {
  quiesceInterruptedOrcadSlot,
  slotProvenStopped,
  stopOrcadSlot,
  type OrcadSlotOptions
} from './orcad-recovery-slot'
import { ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME } from '../install/orcad-remote-host-support'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { readWslOrcadIncumbent } from '../../wsl/orcad/wsl-orcad-incumbent'
import { emptyOrcadActivationRecord } from './orcad-activation-record'
import { ORCAD_BUILD_TARGET_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'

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
  mkdirSync(join(root, '.orca'), { recursive: true })
  writeFileSync(join(remoteDir, ORCAD_PID_FILENAME), `${deadPid()}\n`)
  writeFileSync(join(remoteDir, ORCAD_READINESS_FILENAME), '')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const lockControl = () => ({ retainOnError: vi.fn(), retain: vi.fn(), recovered: vi.fn() })
const oldSlot = () => ({ version: '0.1.0+old', remoteDir, buildHash: 'unused' })

describeOnPosix('stopping an incumbent with a dead PID and zero-byte readiness', () => {
  // A wake that failed before exec removed the PID file first, so the stop finds none.
  it('counts an incumbent with no PID file as stopped once liveness and owners agree', async () => {
    unlinkSync(join(remoteDir, ORCAD_PID_FILENAME))
    expect(await stopOrcadSlot(options(), remoteDir, false)).toBe('no-pid')
    expect(await stopTransactionIncumbent(options(), oldSlot(), lockControl())).toBeNull()
  })

  // SSH legacy launchers recorded a waiting shell; it can die while the runtime it started serves on.
  it('refuses a dead recorded shell whose runtime still serves and holds the lock', async () => {
    writeFileSync(
      join(remoteDir, ORCAD_READINESS_FILENAME),
      JSON.stringify({ type: 'orca_server_ready', health: { pid: process.pid } })
    )
    writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: process.pid }))
    expect(await stopOrcadSlot(options(), remoteDir, false)).toBe('unknown')
    expect(await stopTransactionIncumbent(options(), oldSlot(), lockControl())).toMatchObject({
      stopMayBeUnderway: false
    })
  })

  it('refuses matching stale PID and readiness while another process owns the data root', async () => {
    const pid = Number(deadPid())
    writeFileSync(join(remoteDir, ORCAD_PID_FILENAME), String(pid))
    writeFileSync(
      join(remoteDir, ORCAD_READINESS_FILENAME),
      JSON.stringify({ type: 'orca_server_ready', health: { pid } })
    )
    writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: process.pid }))
    expect(await stopOrcadSlot(options(), remoteDir, false)).toBe('already-exited')
    expect(await stopTransactionIncumbent(options(), oldSlot(), lockControl())).toMatchObject({
      stopMayBeUnderway: false
    })
    unlinkSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME))
    expect(await stopTransactionIncumbent(options(), oldSlot(), lockControl())).toBeNull()
  })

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

  // An older launcher recorded a shell that died while its runtime still holds the data root.
  describe('while a live process still owns the data root', () => {
    beforeEach(() => {
      writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: process.pid }))
    })

    it('does not count the incumbent as stopped', async () => {
      const lock = { retainOnError: vi.fn(), retain: vi.fn(), recovered: vi.fn() }
      const stopped = await stopTransactionIncumbent(
        options(),
        { version: '0.1.0+old', remoteDir, buildHash: 'unused' },
        lock
      )
      expect(stopped).toMatchObject({ stopMayBeUnderway: false })
    })

    it('leaves a failed wake uncounted rather than stopped', async () => {
      await expect(slotProvenStopped(options(), remoteDir)).resolves.toBe(false)
      writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: 1 << 22 }))
      await expect(slotProvenStopped(options(), remoteDir)).resolves.toBe(true)
      writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: process.pid }))
      const incumbent = await readWslOrcadIncumbent(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed wake reads only the record and slot paths.
          context: {
            activationRecord: {
              ...emptyOrcadActivationRecord(),
              active: '0.1.0+old',
              activatedAt: '2026-11-01T00:00:00.000Z'
            },
            remoteHome: root,
            host: options().host
          } as never,
          slot: options()
        },
        {
          wake: async () => {
            throw new Error('orcad_instance_lock_held')
          },
          probe: vi.fn(),
          readBuildHash: vi.fn(),
          listen: vi.fn(),
          census: vi.fn(),
          provenStopped: slotProvenStopped
        }
      )
      expect(incumbent.census.incumbentStopped).toBeUndefined()
    })
  })
})

// The incumbent was proven stopped and could not start, so a failed update leaves it stopped, not fenced.
describeOnPosix('rolling back past an incumbent that could not start', () => {
  it('reads a stopped incumbent without its build hash, and only then', async () => {
    expect(await resolveTransactionIncumbent(options(), '0.1.0+old', false)).toHaveProperty(
      'unverified'
    )
    expect(await resolveTransactionIncumbent(options(), '0.1.0+old', true)).toMatchObject({
      version: '0.1.0+old',
      remoteDir,
      buildHash: ''
    })
  })

  it('restores without relaunching the incumbent after the candidate fails', async () => {
    const candidateDir = join(root, '.orca-remote', 'orcad-0.2.0+new')
    mkdirSync(candidateDir, { recursive: true })
    writeFileSync(join(candidateDir, ORCAD_PID_FILENAME), `${deadPid()}\n`)
    const lock = lockControl()
    const restored = await restoreAfterRejectedCandidate(options(), lock, {
      launchedDir: candidateDir,
      launchedVersion: '0.2.0+new',
      transactionStartedAt: '2026-12-04T00:00:00.000Z',
      incumbent: oldSlot(),
      restoreState: null,
      leaveIncumbentStopped: true
    })
    expect(restored).toContain('left stopped')
    expect(lock.retain).not.toHaveBeenCalled()
    expect(lock.recovered).toHaveBeenCalled()
  })

  it('releases the fence after a snapshot failure without relaunching', async () => {
    const lock = lockControl()
    expect(await restartAfterSnapshotFailure(options(), oldSlot(), lock, true)).toContain(
      'left stopped'
    )
    expect(lock.retain).not.toHaveBeenCalled()
  })
})

// The first census can predate a start; only a stop that sent no signal may leave the incumbent stopped.
describeOnPosix('stopping an incumbent that is serving after all', () => {
  it('reports the signal, so rollback relaunches it', async () => {
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 30000)', join(remoteDir, 'orcad.js')],
      { stdio: 'ignore' }
    )
    try {
      writeFileSync(join(remoteDir, ORCAD_PID_FILENAME), `${child.pid}\n`)
      writeFileSync(
        join(remoteDir, ORCAD_READINESS_FILENAME),
        JSON.stringify({ type: 'orca_server_ready', health: { pid: child.pid } })
      )
      const signalled = vi.fn()
      const stopped = await stopTransactionIncumbent(options(), oldSlot(), lockControl(), signalled)
      expect(stopped).toBeNull()
      expect(signalled).toHaveBeenCalledOnce()
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('reports no signal for a proven-dead incumbent', async () => {
    const signalled = vi.fn()
    expect(
      await stopTransactionIncumbent(options(), oldSlot(), lockControl(), signalled)
    ).toBeNull()
    expect(signalled).not.toHaveBeenCalled()
  })
})

// The incumbent's own runtime may be what broke (#52171); the candidate's can read the owner records.
describeOnPosix('proving a stop when the incumbent runtime cannot start', () => {
  it('reads the data-root owners through the candidate slot', async () => {
    // A slot that names a Bun build target but has no runtime exits 78 before reading anything.
    writeFileSync(join(remoteDir, ORCAD_BUILD_TARGET_FILENAME), 'linux-x64')
    const candidateDir = join(root, '.orca-remote', 'orcad-0.2.0+new')
    mkdirSync(candidateDir, { recursive: true })
    expect(await slotProvenStopped(options(), remoteDir)).toBe(false)
    expect(await slotProvenStopped(options(), remoteDir, [candidateDir])).toBe(true)
    expect(
      await stopTransactionIncumbent(options(), oldSlot(), lockControl(), undefined, candidateDir)
    ).toBeNull()
    // A live owner read through the candidate still refuses.
    writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: process.pid }))
    expect(await slotProvenStopped(options(), remoteDir, [candidateDir])).toBe(false)
  })

  it('reads them through the incumbent when a crashed standalone candidate cannot answer', async () => {
    const candidateDir = join(root, '.orca-remote', 'orcad-0.2.0+new')
    mkdirSync(candidateDir, { recursive: true })
    writeFileSync(join(candidateDir, '.aot'), '1')
    writeFileSync(join(candidateDir, 'orcad'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const quiesce = () => quiesceInterruptedOrcadSlot(options(), '0.2.0+new', oldSlot())
    await expect(quiesce()).resolves.toBe('exited')
    writeFileSync(join(root, '.orca', ORCAD_LOCK_FILE_NAME), JSON.stringify({ pid: process.pid }))
    await expect(quiesce()).rejects.toThrow(/could not be confirmed stopped/)
  })
})
