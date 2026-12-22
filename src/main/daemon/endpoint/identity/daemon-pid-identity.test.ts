import { parseDaemonPidOwner } from './daemon-pid-file-parse'
import { describe, expect, it, vi } from 'vitest'
import { commandLineMatchesDaemon, inspectDaemonProcessIdentity } from './daemon-pid-identity'
import * as processIdentityQuery from './daemon-process-identity-query'
import * as readyIdentity from './daemon-ready-identity'
import { readSystemBootId } from '../../../system/system-boot'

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
    const bootNow = (await readSystemBootId()) ?? 'boot-a'
    // WSL2 btime drift moved the computed start 20 minutes away from the recorded one.
    using _ps = vi.spyOn(processIdentityQuery, 'getPsProcessIdentityAsync').mockResolvedValue({
      commandLine: `node /opt/orca/daemon-entry.js --socket ${socketPath} --token ${tokenPath}`,
      startedAtMs: startedAtMs + 20 * 60_000
    })
    using _incarnation = vi
      .spyOn(readyIdentity, 'readDaemonProcessIncarnation')
      .mockResolvedValue({ linuxStartTicks: '45466592', bootId: bootNow })
    const inspect = (recorded: { linuxStartTicks?: string; bootId?: string }) =>
      inspectDaemonProcessIdentity(2_147_483_647, socketPath, tokenPath, {
        startedAtMs,
        ...recorded
      })

    expect(await inspect({ linuxStartTicks: '45466592', bootId: bootNow })).toBe('match')
    expect(await inspect({ linuxStartTicks: '45466593', bootId: bootNow })).toBe('mismatch')
    expect(await inspect({ linuxStartTicks: '45466592', bootId: 'boot-b' })).toBe('mismatch')
    expect(await inspect({ bootId: bootNow })).toBe('unknown')
  }
)

// After a power cut the old daemon's PID often belongs to another user's process, which only answers EPERM.
it.skipIf(process.platform === 'win32')(
  'reads a record from another boot as gone even when its PID now answers EPERM',
  async () => {
    const bootNow = await readSystemBootId()
    // Without a readable boot id there is no proof to test; fail loudly rather than pass vacuously.
    expect(bootNow).toEqual(expect.any(String))
    using _kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    })
    const inspect = (bootId: string) =>
      inspectDaemonProcessIdentity(
        4327,
        '/run/orca/daemon-v75.sock',
        '/run/orca/daemon-v75.token',
        {
          startedAtMs: 1_797_975_000_000,
          linuxStartTicks: '19300',
          bootId
        }
      )

    expect(await inspect('boot-before-power-cut')).toBe('mismatch')
    expect(await inspect(bootNow!)).toBe('unknown')
  }
)
