import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDaemonPidOwner } from './daemon-pid-file-parse'
import { describe, expect, it, vi } from 'vitest'
import {
  commandLineMatchesDaemon,
  inspectDaemonProcessIdentity,
  readVerifiedDaemonPid
} from './daemon-pid-identity'
import * as processIdentityQuery from './daemon-process-identity-query'
import * as readyIdentity from './daemon-ready-identity'

describe('commandLineMatchesDaemon', () => {
  const winPipe = '\\\\?\\pipe\\orca-terminal-host-v72-0123456789ab'
  const winToken = 'C:\\Users\\alice\\AppData\\Roaming\\Orca\\daemon-runtime\\daemon-v72.token'

  it('rejects unrelated Windows processes even when command line contains the named pipe path', () => {
    expect(
      commandLineMatchesDaemon(
        `"C:\\Windows\\System32\\notepad.exe" --socket ${winPipe} --token ${winToken}`,
        winPipe,
        winToken
      )
    ).toBe(false)
    expect(
      commandLineMatchesDaemon(
        `C:\\Windows\\System32\\cmd.exe /c echo ${winPipe} ${winToken}`,
        winPipe,
        winToken
      )
    ).toBe(false)
    expect(
      commandLineMatchesDaemon(
        `cmd /c C:\\Program Files\\Orca\\orca-terminal-host.exe --socket ${winPipe} --token ${winToken}`,
        winPipe,
        winToken
      )
    ).toBe(false)
    expect(
      commandLineMatchesDaemon(
        `cmd.exe /c C:\\Program Files\\Orca\\orca-terminal-host.exe --socket ${winPipe} --token ${winToken}`,
        winPipe,
        winToken
      )
    ).toBe(false)
  })

  it('accepts daemon-entry and daemon-relay-entry with Windows pipe paths', () => {
    expect(
      commandLineMatchesDaemon(
        `"C:\\Program Files\\Orca\\Orca.exe" "C:\\Program Files\\Orca\\resources\\app.asar.unpacked\\out\\main\\daemon-entry.js" --socket ${winPipe} --token ${winToken}`,
        winPipe,
        winToken
      )
    ).toBe(true)
    expect(
      commandLineMatchesDaemon(
        `node /app/out/main/daemon-relay-entry.js --socket /tmp/daemon-v72.sock --token /tmp/daemon-v72.token`,
        '/tmp/daemon-v72.sock',
        '/tmp/daemon-v72.token'
      )
    ).toBe(true)
  })

  it('accepts legacy orca-terminal-host executables only when matched as argv[0]', () => {
    expect(
      commandLineMatchesDaemon(
        `"C:\\Program Files\\Orca\\resources\\bin\\orca-terminal-host.exe" --socket ${winPipe} --token ${winToken}`,
        winPipe,
        winToken
      )
    ).toBe(true)
    expect(
      commandLineMatchesDaemon(
        `/Applications/Orca Agents.app/Contents/Resources/bin/orca-terminal-host --socket /tmp/daemon-v65.sock --token /tmp/daemon-v65.token`,
        '/tmp/daemon-v65.sock',
        '/tmp/daemon-v65.token'
      )
    ).toBe(true)
    // Packaged macOS staged the binary under userData, whose path has a space and no `.app/`.
    const macUserData = '/Users/alice/Library/Application Support/Orca'
    const macStagedBin = `${macUserData}/rust-daemon-host/0123456789abcdef/orca-terminal-host`
    const macSocket = `${macUserData}/daemon/daemon-v65.sock`
    const macToken = `${macUserData}/daemon/daemon-v65.token`
    expect(
      commandLineMatchesDaemon(
        `${macStagedBin} --socket ${macSocket} --token ${macToken} --pid-record ${macUserData}/daemon/daemon-v65.pid --launch-nonce n --entry-path ${macStagedBin} --app-version 1.0.0 --spawner-exec-path ${macStagedBin} --login-session-watch`,
        macSocket,
        macToken
      )
    ).toBe(true)
    expect(
      commandLineMatchesDaemon(
        `/bin/sh rel dir/orca-terminal-host --socket ${macSocket} --token ${macToken} --entry-path ${macStagedBin}`,
        macSocket,
        macToken
      )
    ).toBe(false)
    expect(
      commandLineMatchesDaemon(
        `/app/bin/orca-terminal-host\0--socket\0/tmp/daemon-v65.sock\0--token\0/tmp/daemon-v65.token\0`,
        '/tmp/daemon-v65.sock',
        '/tmp/daemon-v65.token'
      )
    ).toBe(true)
    expect(
      commandLineMatchesDaemon(
        `/bin/sh -c "/app/bin/orca-terminal-host --socket /tmp/daemon-v65.sock --token /tmp/daemon-v65.token"`,
        '/tmp/daemon-v65.sock',
        '/tmp/daemon-v65.token'
      )
    ).toBe(false)
    expect(
      commandLineMatchesDaemon(
        `/bin/sh rel/orca-terminal-host --socket /tmp/daemon-v65.sock --token /tmp/daemon-v65.token`,
        '/tmp/daemon-v65.sock',
        '/tmp/daemon-v65.token'
      )
    ).toBe(false)
  })
})

it('never treats ambiguous numeric notation as a legacy daemon owner', () => {
  for (const token of ['1e3', '0x10', '010', '+10', '10.0', '0', '-1', '9007199254740992']) {
    expect(parseDaemonPidOwner(token)).toBeNull()
  }
  expect(parseDaemonPidOwner('123\n')?.pid).toBe(123)
})

it.skipIf(process.platform === 'win32')(
  'trusts recorded Linux boot_id and start ticks over a drifted wall-clock start',
  async () => {
    const socketPath = '/run/orca/daemon-v74.sock'
    const tokenPath = '/run/orca/daemon-v74.token'
    const startedAtMs = 1_797_569_329_307
    using _kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    // WSL2 btime drift moved the computed start 20 minutes away from the recorded one.
    using _ps = vi.spyOn(processIdentityQuery, 'getPsProcessIdentityAsync').mockResolvedValue({
      commandLine: `node /opt/orca/daemon-entry.js --socket ${socketPath} --token ${tokenPath}`,
      startedAtMs: startedAtMs + 20 * 60_000
    })
    using _incarnation = vi
      .spyOn(readyIdentity, 'readDaemonProcessIncarnation')
      .mockResolvedValue({ linuxStartTicks: '45466592', bootId: 'boot-a' })
    const inspect = (recorded: { linuxStartTicks?: string; bootId?: string }) =>
      inspectDaemonProcessIdentity(2_147_483_647, {
        socketPath,
        tokenPath,
        recorded: {
          startedAtMs,
          ...recorded
        }
      })

    expect(await inspect({ linuxStartTicks: '45466592', bootId: 'boot-a' })).toBe('match')
    expect(await inspect({ linuxStartTicks: '45466593', bootId: 'boot-a' })).toBe('mismatch')
    expect(await inspect({ linuxStartTicks: '45466592', bootId: 'boot-b' })).toBe('mismatch')
    expect(await inspect({ bootId: 'boot-a' })).toBe('unknown')
  }
)

it.skipIf(process.platform === 'win32')(
  'recognizes a macOS host whose start report trails ps, without widening the check that allows a kill',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pid-identity-'))
    using _cleanup = { [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }) }
    const socketPath = join(dir, 'daemon-v75.sock')
    const tokenPath = join(dir, 'daemon-v75.token')
    const pid = 2_147_483_647
    using _kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    using _ps = vi.spyOn(processIdentityQuery, 'getPsProcessIdentityAsync').mockResolvedValue({
      commandLine: `node /app/daemon-entry.js --socket ${socketPath} --token ${tokenPath}`,
      startedAtMs: 1_798_104_594_000
    })
    const verifiedPid = async (startedAtMs: number) => {
      writeFileSync(join(dir, 'daemon-v75.pid'), JSON.stringify({ pid, startedAtMs }))
      return (await readVerifiedDaemonPid(dir, socketPath, tokenPath, 75))?.pid
    }

    // Measured on an M4 MacBook Air.
    const trailing = 1_798_104_595_891
    expect(await verifiedPid(trailing)).toBe(pid)
    expect(await verifiedPid(1_798_104_597_500)).toBeUndefined()
    // A process started after the recorded host is not that host.
    expect(await verifiedPid(1_798_104_592_000)).toBeUndefined()
    expect(
      await inspectDaemonProcessIdentity(pid, {
        socketPath,
        tokenPath,
        recorded: { startedAtMs: trailing }
      })
    ).toBe('unknown')
  }
)
