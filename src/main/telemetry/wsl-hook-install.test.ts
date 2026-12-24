import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { SshChannelMultiplexer } from '../ssh/protocol/ssh-channel-multiplexer'
import { setDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { installWslGuestHooks } from '../agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import { WslHookRelayManager } from '../agent-hooks/wsl-relay/wsl-hook-relay-manager'
import { telemetryEventSampleRate } from './event-sampling'

beforeEach(() => {
  setDesktopProfileTelemetryOwner('/test-profile')
})

afterEach(() => {
  setDesktopProfileTelemetryOwner(null)
})

describe('WSL hook installation telemetry', () => {
  it('rejects unknown properties and samples installation outcomes', () => {
    expect(
      eventSchemas.wsl_hook_install.safeParse({
        result: 'failed',
        reason: 'bundle_missing',
        installed_count: 0,
        failed_count: 0,
        distro: 'Ubuntu'
      }).success
    ).toBe(false)
    expect(telemetryEventSampleRate('wsl_hook_install', {}, 0, () => undefined)).toBe(0.1)
  })

  it('reports installer_threw and rethrows, calls installHooks for empty remoteAgents, and isolates throwing reporters', async () => {
    const makeMux = (agents: string[]): SshChannelMultiplexer => {
      const stub = {
        isDisposed: () => false,
        request: vi.fn(async () => ({ agents, versions: { claude: 'claude 1.0.0' } }))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installWslGuestHooks only calls request() and isDisposed().
      return stub as unknown as SshChannelMultiplexer
    }

    const boom = new Error('sftp channel closed')
    const outcomes: unknown[] = []
    await expect(
      installWslGuestHooks({
        mux: makeMux(['claude']),
        guestHome: '/home/u',
        codexHomePath: null,
        distro: 'Ubuntu',
        settings: null,
        warn: vi.fn(),
        installCodex: async () => null,
        installHooks: async () => {
          throw boom
        },
        onOutcome: (o) => outcomes.push(o)
      })
    ).rejects.toBe(boom)
    expect(outcomes).toEqual([
      { result: 'failed', reason: 'installer_threw', installed_count: 0, failed_count: 0 }
    ])

    const seenAgents: unknown[] = []
    await expect(
      installWslGuestHooks({
        mux: makeMux(['codex']),
        guestHome: '/home/u',
        codexHomePath: '/mnt/c/codex',
        distro: 'Ubuntu',
        settings: null,
        warn: vi.fn(),
        installCodex: async () => ({
          agent: 'codex',
          state: 'installed',
          configPath: '',
          managedHooksPresent: true,
          detail: null
        }),
        installHooks: async (_sftp, _home, opts) => (seenAgents.push(opts?.agents), []),
        onOutcome: () => {
          throw new Error('telemetry boom')
        }
      })
    ).resolves.toBeUndefined()
    expect(seenAgents).toEqual([[]])

    const emitted: unknown[] = []
    const mgr = new WslHookRelayManager({
      platform: () => 'win32',
      remoteHooksEnabled: () => true,
      managedHookSettings: () => null,
      blockedForExec: async () => null,
      hookCoordsEnv: () => ({ ORCA_AGENT_HOOK_PORT: '1234', ORCA_AGENT_HOOK_TOKEN: 'tok' }),
      resolveBundle: () => null,
      warn: vi.fn(),
      reportHookInstall: (o) => {
        emitted.push(o)
        throw new Error('reporter boom')
      }
    })
    await mgr.ensureForDistro('Ubuntu')
    await mgr.ensureForDistro('ubuntu')
    await mgr.ensureForDistro('Debian')
    expect(emitted).toEqual([
      { result: 'failed', reason: 'bundle_missing', installed_count: 0, failed_count: 0 },
      { result: 'failed', reason: 'bundle_missing', installed_count: 0, failed_count: 0 }
    ])
  })
})
