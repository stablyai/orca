import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import type { SshChannelMultiplexer } from '../ssh/protocol/ssh-channel-multiplexer'
import { setDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { installWslGuestHooks } from '../agent-hooks/wsl-relay/wsl-hook-fs-adapter'
import {
  createFakeChild,
  createFakeGuestTransport
} from '../agent-hooks/wsl-relay/wsl-hook-relay-guest.test-fixture'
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
      {
        result: 'failed',
        reason: 'installer_threw',
        installed_count: 0,
        failed_count: 1,
        claude: 'no_status'
      }
    ])

    await expect(
      installWslGuestHooks({
        mux: makeMux(['codex', 'claude', 'antigravity', 'gemini']),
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
        installHooks: async () => {
          throw boom
        },
        onOutcome: (o) => outcomes.push(o)
      })
    ).rejects.toBe(boom)
    expect(outcomes.slice(1)).toEqual([
      {
        result: 'partial',
        reason: 'installer_threw',
        installed_count: 1,
        failed_count: 3,
        codex: 'installed',
        claude: 'no_status',
        antigravity: 'no_status'
      }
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

  it('tears down, marks failed and schedules restart when installer rejects and reporter throws', async () => {
    vi.useFakeTimers()
    const emitted: unknown[] = []
    const spawns: { distro: string; kill: ReturnType<typeof vi.fn> }[] = []
    const transports: ReturnType<typeof createFakeGuestTransport>[] = []
    const isDistroRunning = vi.fn(async () => true)
    let installCalls = 0
    let debianAttempts = 0
    const mgr = new WslHookRelayManager({
      platform: () => 'win32',
      remoteHooksEnabled: () => true,
      managedHookSettings: () => null,
      blockedForExec: async () => null,
      hookCoordsEnv: () => ({ ORCA_AGENT_HOOK_PORT: '1234', ORCA_AGENT_HOOK_TOKEN: 'tok' }),
      instanceKey: () => 'test-instance',
      resolveBundle: () => ({ jsPath: '/fake/bundle.js', version: '1.0.0' }),
      bridgePtyPresence: { count: () => 1, onChange: () => () => {} },
      daemonBridgeSessions: async () => 'none',
      ingest: vi.fn(),
      beginRelaySession: vi.fn(),
      receiveClaudeAgentView: () => ({}),
      resolvePaneRoot: async () => ({}),
      bindInterruptReconciliation: () => () => {},
      pluginSources: () => ({}),
      isDistroRunning,
      deferUntilRunning: vi.fn(),
      warn: vi.fn(),
      spawnRelay: (distro) => {
        const fake = createFakeChild()
        spawns.push({ distro, kill: fake.kill })
        return fake.child
      },
      waitForSentinel: async () => {
        const current = spawns.at(-1)
        if (current?.distro === 'Debian' && ++debianAttempts === 1) {
          throw new Error('relay handshake failed')
        }
        const guest = createFakeGuestTransport()
        transports.push(guest)
        return guest.transport
      },
      installCodex: async () => null,
      installHooks: async () => {
        if (++installCalls === 1) {
          throw new Error('sftp channel closed')
        }
        return [
          {
            agent: 'claude',
            state: 'installed',
            configPath: '/home/u/.claude/settings.json',
            managedHooksPresent: true,
            detail: null
          }
        ]
      },
      reportHookInstall: (o) => {
        emitted.push(o)
        throw new Error('reporter boom')
      }
    })

    try {
      await mgr.ensureForDistro('Ubuntu', undefined, 'claude')

      expect(emitted).toEqual([
        {
          result: 'failed',
          reason: 'installer_threw',
          installed_count: 0,
          failed_count: 1,
          claude: 'no_status'
        }
      ])
      expect(spawns).toHaveLength(1)
      expect(spawns[0].kill).toHaveBeenCalled()
      expect(transports[0].isClosed()).toBe(true)
      expect(mgr.getGuestEndpointFilePath('Ubuntu')).toBeNull()
      expect(isDistroRunning).not.toHaveBeenCalled()

      await mgr.ensureForDistro('Ubuntu', undefined, 'claude')
      expect(spawns).toHaveLength(1)

      await mgr.ensureForDistro('Debian')
      expect(emitted).toEqual([
        {
          result: 'failed',
          reason: 'installer_threw',
          installed_count: 0,
          failed_count: 1,
          claude: 'no_status'
        },
        { result: 'failed', reason: 'relay_start', installed_count: 0, failed_count: 0 }
      ])
      expect(spawns[1].kill).toHaveBeenCalled()
      expect(mgr.getGuestEndpointFilePath('Debian')).toBeNull()

      await vi.runOnlyPendingTimersAsync()

      expect(isDistroRunning).toHaveBeenCalledWith('Ubuntu', expect.any(Object))
      expect(isDistroRunning).toHaveBeenCalledWith('Debian', expect.any(Object))
      expect(spawns.filter((s) => s.distro === 'Ubuntu')).toHaveLength(2)
      expect(spawns.filter((s) => s.distro === 'Debian')).toHaveLength(2)
      expect(mgr.getGuestEndpointFilePath('Ubuntu')).toBe(
        '/home/u/.orca-wsl/agent-hooks/instance-test-instance/endpoint.env'
      )
      expect(mgr.getGuestEndpointFilePath('Debian')).toBe(
        '/home/u/.orca-wsl/agent-hooks/instance-test-instance/endpoint.env'
      )
      expect(emitted).toEqual([
        {
          result: 'failed',
          reason: 'installer_threw',
          installed_count: 0,
          failed_count: 1,
          claude: 'no_status'
        },
        { result: 'failed', reason: 'relay_start', installed_count: 0, failed_count: 0 }
      ])
    } finally {
      mgr.disposeAll()
      vi.useRealTimers()
    }
  })
})
