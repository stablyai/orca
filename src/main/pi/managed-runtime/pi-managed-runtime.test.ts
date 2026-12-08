import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isManagedAgentCli,
  managedAgentCli
} from '../../managed-agent-cli/managed-agent-cli-registry'
import { PI_MANAGED_CLI, piManagedCommand, piManagedTarget } from './pi-managed-runtime'

describe('PI_MANAGED_CLI', () => {
  it('registers pi in the managed agent CLI registry', () => {
    expect(isManagedAgentCli('pi')).toBe(true)
    expect(managedAgentCli('pi')).toBe(PI_MANAGED_CLI)
  })

  it('resolves supported platform targets and executable paths', () => {
    expect(piManagedTarget('darwin', 'arm64')).toBe('darwin-arm64')
    expect(piManagedTarget('win32', 'x64')).toBe('windows-x64')
    expect(piManagedTarget('darwin', 'ia32')).toBeNull()
    expect(piManagedCommand('darwin')).toBe('pi/pi')
    expect(piManagedCommand('win32')).toBe('pi/pi.exe')
    expect(PI_MANAGED_CLI.executable('/tmp/pi-1.8.0')).toBe(
      join('/tmp/pi-1.8.0', ...piManagedCommand().split('/'))
    )
  })
})
