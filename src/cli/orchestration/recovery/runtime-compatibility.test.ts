import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveCompatibilityCliCommand,
  resolvePackagedWindowsCompatibilityCommand,
  withInvokedCliCommandInNextStep
} from './runtime-compatibility'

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
  it.runIf(process.platform === 'linux')(
    'rewrites executable commands without corrupting quoted selectors',
    () => {
      vi.stubEnv('ORCA_CLI_COMMAND', 'orca-ide')
      expect(
        withInvokedCliCommandInNextStep(
          "Run `orca computer get-app-state --app <app> --json --environment 'orca dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `orca-ide computer get-app-state --app <app> --json --environment 'orca dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "Run `orca computer get-app-state --app <app> --json --environment 'run orca dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `orca-ide computer get-app-state --app <app> --json --environment 'run orca dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "orca status --environment 'it'\\''$ orca `orca dev`' --json"
        )
      ).toBe("orca-ide status --environment 'it'\\''$ orca `orca dev`' --json")
      expect(
        withInvokedCliCommandInNextStep(
          "Do not re-run 'orca open' to recover, or check 'orca status --json'."
        )
      ).toBe("Do not re-run 'orca-ide open' to recover, or check 'orca-ide status --json'.")
      expect(withInvokedCliCommandInNextStep('Element "a`b" not found. Run `orca snapshot`.')).toBe(
        'Element "a`b" not found. Run `orca-ide snapshot`.'
      )
    }
  )
})
