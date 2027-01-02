import { describe, expect, it } from 'vitest'
import { resolveWslCheckoutRuntimeSummary } from './wsl-checkout-runtime-summary'

const READY_CAPABILITIES = {
  wslAvailable: true,
  wslDistros: ['Ubuntu', 'kali-linux'],
  hostPlatform: 'win32' as const,
  isLoading: false,
  hasCached: true
}

const DEFAULT_SETTINGS = {
  localWindowsRuntimeDefault: { kind: 'windows-host' as const }
}

const BASE_PROJECT = {
  id: 'proj-1'
}

describe('resolveWslCheckoutRuntimeSummary', () => {
  it('returns null for non-Windows hosts, remote hosts, and non-WSL paths', () => {
    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: false,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: BASE_PROJECT,
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toBeNull()

    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'runtime:wsl:kali-linux',
        checkoutPath: '/home/user/repo',
        project: BASE_PROJECT,
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toBeNull()

    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: 'C:\\Users\\user\\repo',
        project: BASE_PROJECT,
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toBeNull()
  })

  it('infers the WSL distro and effective WSL runtime for imported WSL UNC checkouts', () => {
    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: BASE_PROJECT,
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'wsl', distro: 'kali-linux' }
    })

    // Matches installed distro names case-insensitively and handles older \\wsl$ spellings.
    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl$\\KALI-LINUX\\home\\user\\repo',
        project: BASE_PROJECT,
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toEqual({
      distro: 'KALI-LINUX',
      runtime: { kind: 'wsl', distro: 'kali-linux' }
    })
  })

  it('reports checking before the local WSL capability probe settles', () => {
    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: BASE_PROJECT,
        settings: DEFAULT_SETTINGS,
        capabilities: {
          wslAvailable: false,
          wslDistros: [],
          hostPlatform: null,
          isLoading: false,
          hasCached: false
        }
      })
    ).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'checking' }
    })
  })

  it('reports undetermined when WSL is unavailable, the distro is missing, or the probe failed', () => {
    const missingDistro = resolveWslCheckoutRuntimeSummary({
      isLocalWindowsHost: true,
      hostId: 'local',
      checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
      project: BASE_PROJECT,
      settings: DEFAULT_SETTINGS,
      capabilities: {
        ...READY_CAPABILITIES,
        wslDistros: ['Ubuntu']
      }
    })
    expect(missingDistro).toMatchObject({
      distro: 'kali-linux',
      runtime: {
        kind: 'undetermined',
        reason: 'unavailable',
        repair: { reason: 'wsl-distro-missing' }
      }
    })

    const wslUnavailable = resolveWslCheckoutRuntimeSummary({
      isLocalWindowsHost: true,
      hostId: 'local',
      checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
      project: BASE_PROJECT,
      settings: DEFAULT_SETTINGS,
      capabilities: {
        ...READY_CAPABILITIES,
        wslAvailable: false,
        wslDistros: []
      }
    })
    expect(wslUnavailable).toMatchObject({
      distro: 'kali-linux',
      runtime: {
        kind: 'undetermined',
        reason: 'unavailable',
        repair: { reason: 'wsl-unavailable' }
      }
    })

    const failedProbe = resolveWslCheckoutRuntimeSummary({
      isLocalWindowsHost: true,
      hostId: 'local',
      checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
      project: BASE_PROJECT,
      settings: DEFAULT_SETTINGS,
      capabilities: {
        wslAvailable: false,
        wslDistros: [],
        hostPlatform: null,
        isLoading: false,
        hasCached: true
      }
    })
    expect(failedProbe).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'undetermined', reason: 'unavailable' }
    })
  })

  it('reports undetermined when the saved project runtime conflicts with the UNC path distro', () => {
    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: {
          id: 'proj-1',
          localWindowsRuntimePreference: { kind: 'windows-host' }
        },
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'undetermined', reason: 'conflict' }
    })

    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: {
          id: 'proj-1',
          localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' }
        },
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'undetermined', reason: 'conflict' }
    })
  })

  it('passes an explicit saved inherit-global preference through global-default resolution', () => {
    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: {
          id: 'proj-1',
          localWindowsRuntimePreference: { kind: 'inherit-global' }
        },
        settings: DEFAULT_SETTINGS,
        capabilities: READY_CAPABILITIES
      })
    ).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'undetermined', reason: 'conflict' }
    })

    expect(
      resolveWslCheckoutRuntimeSummary({
        isLocalWindowsHost: true,
        hostId: 'local',
        checkoutPath: '\\\\wsl.localhost\\kali-linux\\home\\user\\repo',
        project: {
          id: 'proj-1',
          localWindowsRuntimePreference: { kind: 'inherit-global' }
        },
        settings: { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'kali-linux' } },
        capabilities: READY_CAPABILITIES
      })
    ).toEqual({
      distro: 'kali-linux',
      runtime: { kind: 'wsl', distro: 'kali-linux' }
    })
  })
})
