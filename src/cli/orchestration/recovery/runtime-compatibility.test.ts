import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveCompatibilityCliCommand,
  resolvePackagedWindowsCompatibilityCommand,
  withInvokedCliCommandInNextStep
} from './runtime-compatibility'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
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

  it('accepts a POSIX orca-ide path', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('ORCA_CLI_COMMAND', '/opt/stably-orca/orca-ide')
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('orca-ide')
  })

  it('accepts mixed-case Windows executable basenames', () => {
    vi.stubEnv('ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('ORCA_CLI_COMMAND', 'C:\\Program Files\\Orca\\resources\\bin\\Orca.exe')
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

describe('resolveCompatibilityCliCommand', () => {
  it('names a dev launcher path as orca-dev', () => {
    vi.stubEnv('ORCA_CLI_COMMAND', '/home/alice/orca/out/orca-dev')
    expect(resolveCompatibilityCliCommand()).toBe('orca-dev')
  })
})

describe('withInvokedCliCommandInNextStep', () => {
  it('rewrites the command without rewriting a quoted selector', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.stubEnv('ORCA_CLI_COMMAND', 'orca-ide')
    const step =
      "Run `orca computer get-app-state --app <app> --json --environment 'orca dev'` to see what the app shows now."
    expect(withInvokedCliCommandInNextStep(step)).toBe(
      "Run `orca-ide computer get-app-state --app <app> --json --environment 'orca dev'` to see what the app shows now."
    )
  })
})
