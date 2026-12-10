import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isManagedAgentCli,
  managedAgentCli
} from '../../managed-agent-cli/managed-agent-cli-registry'
import {
  PI_MANAGED_CLI,
  piManagedCommand,
  piManagedPin,
  piManagedTarget
} from './pi-managed-runtime'

describe('PI_MANAGED_CLI', () => {
  it('registers pi in the managed agent CLI registry', () => {
    expect(isManagedAgentCli('pi')).toBe(true)
    expect(managedAgentCli('pi')).toBe(PI_MANAGED_CLI)
  })

  it('resolves supported platform targets, pinned checksums, and executable paths', () => {
    expect(piManagedTarget('darwin', 'arm64')).toBe('darwin-arm64')
    expect(piManagedTarget('win32', 'x64')).toBe('windows-x64')
    expect(piManagedTarget('darwin', 'ia32')).toBeNull()
    expect(piManagedPin('darwin', 'arm64')).toEqual({
      version: '1.8.0',
      url: 'https://github.com/earendil-works/pi/releases/download/v1.8.0/pi-darwin-arm64.tar.gz',
      archiveSha256: 'd5e34f47eea56ec0aad6ef1a3bebb7256dc33392cae5b642f51a35a8443604c4',
      archiveBytes: 48_179_247,
      format: 'tar.gz',
      executables: ['pi/pi']
    })
    expect(piManagedPin('darwin', 'ia32')).toBeNull()
    expect(piManagedCommand('darwin')).toBe('pi/pi')
    expect(piManagedCommand('win32')).toBe('pi/pi.exe')
    expect(PI_MANAGED_CLI.executable('/tmp/pi-1.8.0')).toBe(
      join('/tmp/pi-1.8.0', ...piManagedCommand().split('/'))
    )
  })
})
