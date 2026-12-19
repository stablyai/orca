import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshConnectionState, SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { restoreSshConnectionsForStartup } from './startup-ssh-connection-restore'
import { buildActiveConnectionIdsAtShutdown } from '../lib/workspace/persistence/workspace-session-reconnect-targets'

function sshTarget(id: string, extra: Partial<SshTarget> = {}): SshTarget {
  return {
    id,
    label: id,
    host: `${id}.example.invalid`,
    port: 22,
    username: 'user',
    ...extra
  }
}

describe('migrated SSH-to-managed-orcad startup reconnect & shutdown persistence (#71865)', () => {
  const originalWindow = globalThis.window
  const connectSpy = vi.fn()
  const getStateSpy = vi.fn()
  const listTargetsSpy = vi.fn()

  beforeEach(() => {
    connectSpy.mockReset().mockResolvedValue({ status: 'connected', reconnectAttempt: 0 })
    getStateSpy.mockReset().mockResolvedValue({ status: 'connected', reconnectAttempt: 0 })
    listTargetsSpy.mockReset()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        api: {
          ssh: {
            listTargets: listTargetsSpy,
            connect: connectSpy,
            getState: getStateSpy
          }
        }
      }
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow
    })
  })

  it('skips dialing fenced managed-orcad, provisioning, opted-out, and deleted SSH targets on startup while still dialing direct and diverged targets', async () => {
    listTargetsSpy.mockResolvedValue([
      sshTarget('direct-ssh'),
      sshTarget('migrated-fenced', { orcadFence: { environmentId: 'env-1' } }),
      sshTarget('migrated-empty-changed', {
        orcadFence: { environmentId: 'env-empty', sourceChangedAt: '' }
      }),
      sshTarget('interrupted-unregistered', {
        orcadFence: { environmentId: 'env-unregistered' }
      }),
      sshTarget('migrated-diverged', {
        orcadFence: { environmentId: 'env-2', sourceChangedAt: '2026-12-01T00:00:00.000Z' }
      }),
      sshTarget('provisioning', {
        orcadFence: { environmentId: 'env-3' },
        orcadProvisioning: { requestId: 'env-3', name: 'prov' }
      }),
      sshTarget('opted-out', { reconnectOnLaunch: false })
    ])

    await restoreSshConnectionsForStartup({
      connectionIds: [
        'direct-ssh',
        'migrated-fenced',
        'migrated-empty-changed',
        'interrupted-unregistered',
        'migrated-diverged',
        'provisioning',
        'opted-out',
        'deleted-target'
      ],
      registeredEnvironmentIds: new Set(['env-1', 'env-empty']),
      setDeferredSshReconnectTargets: vi.fn(),
      removeDeferredSshReconnectTarget: vi.fn(),
      publishSshConnectionState: vi.fn()
    })

    const dialedIds = connectSpy.mock.calls.flatMap((call) => {
      const arg: unknown = call[0]
      if (arg && typeof arg === 'object' && 'targetId' in arg && typeof arg.targetId === 'string') {
        return [arg.targetId]
      }
      return []
    })
    expect(dialedIds.toSorted()).toEqual([
      'direct-ssh',
      'interrupted-unregistered',
      'migrated-diverged'
    ])
  })

  it('omits managed-orcad SSH targets from activeConnectionIdsAtShutdown across connected and durable-PTY branches', () => {
    const states = new Map<string, SshConnectionState>([
      [
        'direct-ssh',
        { targetId: 'direct-ssh', status: 'connected', error: null, reconnectAttempt: 0 }
      ],
      [
        'direct-reconnecting',
        {
          targetId: 'direct-reconnecting',
          status: 'reconnecting',
          error: null,
          reconnectAttempt: 1
        }
      ],
      [
        'migrated-fenced',
        {
          targetId: 'migrated-fenced',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          managedServer: { kind: 'managed', environmentId: 'env-1' }
        }
      ],
      [
        'migrated-reconnecting',
        {
          targetId: 'migrated-reconnecting',
          status: 'reconnecting',
          error: null,
          reconnectAttempt: 1,
          managedServer: { kind: 'managed', environmentId: 'env-2' }
        }
      ],
      [
        'setting-up',
        {
          targetId: 'setting-up',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          managedServer: { kind: 'setting-up', phase: 'connecting' }
        }
      ]
    ])

    const ids = buildActiveConnectionIdsAtShutdown(
      { sshConnectionStates: states },
      {
        'tab-managed': 'ssh:migrated-reconnecting@@pty-1',
        'tab-direct': 'ssh:direct-reconnecting@@pty-2'
      }
    )
    expect(ids).toEqual(['direct-ssh', 'direct-reconnecting'])
  })
})
