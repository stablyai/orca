import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const { resolveWindowsPowerShellSpawnChain } = vi.hoisted(() => ({
  resolveWindowsPowerShellSpawnChain: vi.fn(() => ['pwsh.exe', 'powershell.exe'])
}))

vi.mock('./powershell-executable', () => ({ resolveWindowsPowerShellSpawnChain }))

import { buildWindowsPowerShellSpawnAttempts } from './shell-fallback-chain'

describe('buildWindowsPowerShellSpawnAttempts', () => {
  it('accepts a mixed-case PowerShell path and passes it to the resolver', () => {
    resolveWindowsPowerShellSpawnChain.mockClear()
    buildWindowsPowerShellSpawnAttempts({
      shellPath: 'C:\\Windows\\System32\\PwSh.Exe',
      cwd: 'C:\\Users\\alice',
      defaultCwd: 'C:\\Users\\alice'
    })

    expect(resolveWindowsPowerShellSpawnChain).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\PwSh.Exe',
      undefined
    )
  })

  it('returns no attempts for a non-PowerShell shell', () => {
    resolveWindowsPowerShellSpawnChain.mockClear()
    const attempts = buildWindowsPowerShellSpawnAttempts({
      shellPath: 'C:\\Windows\\System32\\cmd.exe',
      cwd: 'C:\\Users\\alice',
      defaultCwd: 'C:\\Users\\alice'
    })

    expect(attempts).toEqual([])
    expect(resolveWindowsPowerShellSpawnChain).not.toHaveBeenCalled()
  })

  it('shares one staged startup file across PowerShell candidates', () => {
    const startupCommand = `orca ${'x'.repeat(22_000)}`
    const attempts = buildWindowsPowerShellSpawnAttempts({
      shellPath: 'pwsh.exe',
      cwd: 'C:\\Users\\alice',
      defaultCwd: 'C:\\Users\\alice',
      wslContext: undefined,
      startupCommand,
      resolveOptions: {}
    })

    expect(attempts).toHaveLength(2)
    expect(attempts[0]!.startupCommandStaging).toBeDefined()
    expect(attempts[1]!.startupCommandStaging).toBe(attempts[0]!.startupCommandStaging)
    const staging = attempts[0]!.startupCommandStaging!
    expect(existsSync(staging.scriptPath)).toBe(true)
    staging.cleanup()
    expect(existsSync(staging.directoryPath)).toBe(false)
  })
})
