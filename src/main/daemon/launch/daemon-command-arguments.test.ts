import { describe, expect, it } from 'vitest'
import { parseArgs } from './daemon-command-arguments'
import { buildDaemonScriptArgs } from './daemon-launched-child-spawn'
import { liveHandoverDeclineReason } from './daemon-live-handover'

describe('daemon command arguments', () => {
  const baseOptions = {
    entryPath: '/app/out/main/daemon-entry.js',
    userDataPath: '/tmp/orca-user-data',
    socketPath: '/tmp/orca-runtime/.ho-1234abcd.sock',
    tokenPath: '/tmp/orca-runtime/.ho-1234abcd.tok',
    pidPath: '/tmp/orca-runtime/.ho-1234abcd.pid',
    launchNonce: 'nonce-handover-1',
    macosLoginSessionWatch: false
  }

  it('round-trips staged handover launch arguments through buildDaemonScriptArgs and parseArgs', () => {
    const argv = buildDaemonScriptArgs(baseOptions, '/app/orca')
    const parsed = parseArgs(argv)

    expect(parsed.socketPath).toBe(baseOptions.socketPath)
    expect(parsed.tokenPath).toBe(baseOptions.tokenPath)
    expect(parsed.pidPath).toBe(baseOptions.pidPath)
    expect(parsed.launchNonce).toBe(baseOptions.launchNonce)
    expect(parsed.entryPath).toBe(baseOptions.entryPath)
    expect(parsed.spawnerExecPath).toBe('/app/orca')
  })

  it('rejects empty pidPath or launchNonce in buildDaemonScriptArgs', () => {
    expect(() => buildDaemonScriptArgs({ ...baseOptions, pidPath: '' }, '/app/orca')).toThrow(
      /pidPath/
    )
    expect(() => buildDaemonScriptArgs({ ...baseOptions, pidPath: '   ' }, '/app/orca')).toThrow(
      /pidPath/
    )
    expect(() => buildDaemonScriptArgs({ ...baseOptions, launchNonce: '' }, '/app/orca')).toThrow(
      /launchNonce/
    )
    expect(() =>
      buildDaemonScriptArgs({ ...baseOptions, launchNonce: '   ' }, '/app/orca')
    ).toThrow(/launchNonce/)
  })

  it('fails naming the paired flag when its value is empty or missing', () => {
    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record',
        '',
        '--launch-nonce',
        baseOptions.launchNonce
      ])
    ).toThrow(/--pid-record/)

    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record',
        baseOptions.pidPath,
        '--launch-nonce',
        ''
      ])
    ).toThrow(/--launch-nonce/)

    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record'
      ])
    ).toThrow(/--pid-record/)
  })

  it('keeps the pid-record and launch-nonce pair rule strict', () => {
    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--pid-record',
        baseOptions.pidPath
      ])
    ).toThrow(/together/)

    expect(() =>
      parseArgs([
        '--socket',
        baseOptions.socketPath,
        '--token',
        baseOptions.tokenPath,
        '--launch-nonce',
        baseOptions.launchNonce
      ])
    ).toThrow(/together/)
  })

  it('declines live handover on Linux and Windows and keeps macOS cross-protocol enabled', () => {
    expect(liveHandoverDeclineReason('same-protocol', 'linux')).toMatch(/Linux/)
    expect(liveHandoverDeclineReason('cross-protocol', 'linux')).toMatch(/Linux/)
    expect(liveHandoverDeclineReason('same-protocol', 'win32')).toMatch(/Windows/)
    expect(liveHandoverDeclineReason('cross-protocol', 'win32')).toMatch(/Windows/)
    expect(liveHandoverDeclineReason('same-protocol', 'darwin')).toMatch(/same-protocol/)
    expect(liveHandoverDeclineReason('cross-protocol', 'darwin')).toBeNull()
  })
})
