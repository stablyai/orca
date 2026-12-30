import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolvePackagedWindowsCompatibilityCommand } from './runtime-compatibility'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolvePackagedWindowsCompatibilityCommand', () => {
  it('accepts the packaged launcher path a shared tool process publishes', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv(
      'ORCA_CLI_COMMAND',
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    )
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('orca')
  })

  it('still refuses anything that is not the Orca launcher', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('ORCA_CLI_COMMAND', 'C:\\Tools\\orca-dev.exe')
    expect(() => resolvePackagedWindowsCompatibilityCommand()).toThrow(
      'did not provide a valid resume command'
    )
  })
})
