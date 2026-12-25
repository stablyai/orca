import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DeviceRegistry } from '../../rpc/server/pairing/device-registry'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LiveActivityPush } from '../../../../shared/notifications/live-activity-contract'
import { HostLiveActivities } from './host-live-activities'

const registration = {
  activityId: 'activity',
  schemaVersion: 2 as const,
  overviewId: '33333333-3333-4333-8333-333333333333',
  scopeKey: 'a'.repeat(64),
  showNames: false,
  bootstrap: {
    revision: 1,
    showNames: false,
    discoveryComplete: true,
    controlKey: 'b'.repeat(64),
    token: 'aabb',
    apnsEnvironment: 'sandbox' as const,
    scopes: ['a'.repeat(64)]
  }
}

it('does not acknowledge a replacement bootstrap rejected after an earlier successful delivery', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(20_000)
  const directory = mkdtempSync(join(tmpdir(), 'orca-bootstrap-rejection-'))
  const registry = new DeviceRegistry(directory)
  const phone = registry.addDevice('Phone', 'mobile')
  const host = new HostLiveActivities(
    {
      sessionTabsInventory: {
        listInventory: async () => ({ snapshots: [], authoritative: true })
      },
      projectLocalAgentSessionTabs: (frame) => ({ frame, complete: true }),
      restoreStructuredAgentSessionTabs: async () => {},
      onMobileSessionTabsChanged: () => () => {}
    },
    registry,
    {
      registerLiveActivityOverview: async (input) => input.revision === 1,
      sendLiveActivity: async () => 'sent'
    }
  )
  try {
    expect(await host.register(phone.deviceId, registration)).toEqual({ registered: true })
    expect(
      await host.register(phone.deviceId, {
        ...registration,
        bootstrap: { ...registration.bootstrap, revision: 2, token: 'ccdd' }
      })
    ).toEqual({ registered: false })
  } finally {
    host.stop()
    vi.useRealTimers()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('retains a published frame when a repeat registration overlaps the initial census', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(100_000)
  const directory = mkdtempSync(join(tmpdir(), 'orca-initial-census-'))
  const registry = new DeviceRegistry(directory)
  const phone = registry.addDevice('Phone', 'mobile')
  const entered = Promise.withResolvers<void>()
  const firstCensus = Promise.withResolvers<void>()
  const overlappingCensus = Promise.withResolvers<void>()
  let census = 0
  let publish: (frame: RuntimeMobileSessionTabsResult) => void = () => {}
  const pushes: LiveActivityPush[] = []
  const host = new HostLiveActivities(
    {
      sessionTabsInventory: {
        listInventory: async () => {
          if (census++ === 0) {
            entered.resolve()
            await firstCensus.promise
          } else {
            await overlappingCensus.promise
          }
          return { snapshots: [], authoritative: true }
        }
      },
      projectLocalAgentSessionTabs: (frame) => ({ frame, complete: true }),
      restoreStructuredAgentSessionTabs: async () => {},
      onMobileSessionTabsChanged: (listener) => {
        publish = (frame) => listener(frame, frame.snapshotVersion)
        return () => {}
      }
    },
    registry,
    {
      registerLiveActivityOverview: async () => true,
      sendLiveActivity: async (push) => {
        pushes.push(push)
        return 'sent'
      }
    }
  )
  try {
    const input = { ...registration, bootstrap: undefined }
    const first = host.register(phone.deviceId, input)
    await entered.promise
    const repeat = host.register(phone.deviceId, input)
    await vi.advanceTimersByTimeAsync(0)
    firstCensus.resolve()
    await vi.advanceTimersByTimeAsync(0)
    publish({
      worktree: 'repo::/workspace',
      publicationEpoch: 'epoch',
      snapshotVersion: 2,
      activeTabId: 'terminal',
      activeTabType: 'terminal',
      activeGroupId: null,
      tabs: [
        {
          type: 'terminal',
          id: 'terminal',
          parentTabId: '11111111-1111-4111-8111-111111111111',
          leafId: '22222222-2222-4222-8222-222222222222',
          title: '',
          isActive: true,
          status: 'ready',
          terminal: 'pty',
          agentStatus: {
            state: 'working',
            paneKey: '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
            prompt: '',
            updatedAt: 20_000,
            stateStartedAt: 20_000,
            stateHistory: []
          }
        }
      ]
    })
    overlappingCensus.resolve()
    expect(await first).toEqual({ registered: true })
    expect(await repeat).toEqual({ registered: true })
    await vi.advanceTimersByTimeAsync(1001)
    expect(pushes.at(-1)?.content.counts.working).toBe(1)
    expect(pushes.at(-1)?.content.complete).toBe(true)
  } finally {
    firstCensus.resolve()
    overlappingCensus.resolve()
    host.stop()
    vi.useRealTimers()
    rmSync(directory, { recursive: true, force: true })
  }
})
