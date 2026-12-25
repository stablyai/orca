/**
 * Shared setup for the mapped-drive classification tests. Each test file keeps its own vi.mock
 * calls (they hoist per file) and hands their state here.
 */
import { afterEach, beforeEach, vi, type Mock } from 'vitest'

export type RunResult = { code: number; timedOut: boolean; stdout: string }

export type WslSetup = {
  installation: 'present' | 'absent' | null
  distros: string[] | null
  // The service queries' answer, when a test holds them in flight.
  probe: Promise<'present' | 'absent'> | null
  registryReadable: boolean
}

export const SHARE = '\\\\wsl.localhost\\orca-qa-own'

/** What Windows says this logon maps; a letter left out has nothing there, so a saved mapping stands. */
export async function logonMaps(
  shares: Record<string, string | null> | 'no answer' | 'no addon'
): Promise<void> {
  const security = await import('../../../shared/secure-storage/windows-security-addon')
  const { createFakeWindowsSecurity } =
    await import('../../../shared/secure-storage/windows-security-addon.test-fixture')
  security.setWindowsSecurityForTests({
    ...createFakeWindowsSecurity(),
    hasNativeExport: () => shares !== 'no addon',
    driveConnectionsAsync: async (letters) => {
      if (typeof shares === 'string') {
        throw new Error(shares)
      }
      return [...letters].map((letter) => (letter in shares ? shares[letter] : ''))
    }
  })
}

type Mocks = {
  readState: Mock<(distro: string) => Promise<'running' | 'stopped'>>
  runProcess: Mock<(request: { args: string[] }) => Promise<RunResult>>
  wsl: WslSetup
}

/**
 * Before each test: Windows, WSL with a distro, the gate's checks installed as main's startup does,
 * and saved answers for L (WSL), D (outside it) and F (failed lookup). Returns the classifier stubs.
 */
export function installMappedDriveClassifierHarness({ readState, runProcess, wsl }: Mocks): {
  classifierSays: (stdout: string) => void
  classifierWaits: (stdout: string) => () => void
} {
  const platform = process.platform
  const pendingRuns: (() => void)[] = []
  const classifierSays = (stdout: string): void => {
    runProcess.mockResolvedValue({ code: 0, timedOut: false, stdout })
  }
  /** A classifier run that settles only when the test says so (or the test ends). */
  const classifierWaits = (stdout: string): (() => void) => {
    let finish: () => void = () => undefined
    runProcess.mockImplementation(
      () =>
        new Promise<RunResult>((resolve) => {
          finish = () => resolve({ code: 0, timedOut: false, stdout })
          pendingRuns.push(finish)
        })
    )
    return () => finish()
  }

  beforeEach(async () => {
    vi.resetModules()
    readState.mockReset().mockResolvedValue('stopped')
    runProcess.mockReset()
    classifierSays(`L||${SHARE}`)
    wsl.installation = 'present'
    wsl.distros = ['Ubuntu']
    wsl.probe = null
    wsl.registryReadable = true
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // As main's Windows startup does: the gate's mapped-drive checks.
    const checks = await import('./wsl-mapped-drive-check-install')
    checks.installMainWslMappedDriveChecks()
    await logonMaps({})
    const lastKnown = await import('./wsl-mapped-drive-last-known')
    lastKnown.seedWslMappedDriveAnswers([
      { letter: 'L', share: SHARE, at: 1, lookup: 'read' },
      { letter: 'D', share: null, at: 1, lookup: 'read' },
      { letter: 'F', share: null, at: 1, lookup: 'failed' }
    ])
  })

  afterEach(() => {
    // A run left hanging would hold the classifier's one-at-a-time queue for the next test.
    pendingRuns.splice(0).forEach((finish) => finish())
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: platform })
  })

  return { classifierSays, classifierWaits }
}
