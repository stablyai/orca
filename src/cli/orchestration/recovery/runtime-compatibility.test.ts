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
    vi.stubEnv('TOPO_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv(
      'TOPO_CLI_COMMAND',
      'C:\\Users\\alice\\AppData\\Local\\Programs\\topo\\resources\\bin\\topo.exe'
    )
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('topo')
  })

  it('accepts a POSIX topo-ide path', () => {
    vi.stubEnv('TOPO_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('TOPO_CLI_COMMAND', '/opt/stably-topo/topo-ide')
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('topo-ide')
  })

  it('accepts mixed-case Windows executable basenames', () => {
    vi.stubEnv('TOPO_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('TOPO_CLI_COMMAND', 'C:\\Program Files\\Topo\\resources\\bin\\Topo.exe')
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('topo')
  })

  it('still refuses anything that is not the Topo launcher', () => {
    vi.stubEnv('TOPO_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('TOPO_CLI_COMMAND', 'C:\\Tools\\topo-dev.exe')
    expect(() => resolvePackagedWindowsCompatibilityCommand()).toThrow(
      'did not provide a valid resume command'
    )
  })
})

describe('resolveCompatibilityCliCommand', () => {
  it('names a dev launcher path as topo-dev', () => {
    vi.stubEnv('TOPO_CLI_COMMAND', '/home/alice/topo/out/topo-dev')
    expect(resolveCompatibilityCliCommand()).toBe('topo-dev')
  })
})

describe('withInvokedCliCommandInNextStep', () => {
  it.runIf(process.platform === 'linux')(
    'rewrites executable commands without corrupting quoted selectors',
    () => {
      vi.stubEnv('TOPO_CLI_COMMAND', 'topo-ide')
      expect(
        withInvokedCliCommandInNextStep(
          "Run `topo computer get-app-state --app <app> --json --environment 'topo dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `topo-ide computer get-app-state --app <app> --json --environment 'topo dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "Run `topo computer get-app-state --app <app> --json --environment 'run topo dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `topo-ide computer get-app-state --app <app> --json --environment 'run topo dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "topo status --environment 'it'\\''$ topo `topo dev`' --json"
        )
      ).toBe("topo-ide status --environment 'it'\\''$ topo `topo dev`' --json")
      expect(
        withInvokedCliCommandInNextStep(
          "Do not re-run 'topo open' to recover, or check 'topo status --json'."
        )
      ).toBe("Do not re-run 'topo-ide open' to recover, or check 'topo-ide status --json'.")
      expect(withInvokedCliCommandInNextStep('Element "a`b" not found. Run `topo snapshot`.')).toBe(
        'Element "a`b" not found. Run `topo-ide snapshot`.'
      )
    }
  )
})
