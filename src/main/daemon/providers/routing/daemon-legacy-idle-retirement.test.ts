import { describe, expect, it, vi } from 'vitest'
import {
  DrainedLegacyRetirementMonitor,
  type DrainedLegacyInventory
} from './daemon-legacy-idle-retirement'

describe('DrainedLegacyRetirementMonitor post-inventory lifecycle', () => {
  it('does not request idle retirement when disposed while listing inventory', async () => {
    let resolveInventory: ((inventory: DrainedLegacyInventory) => void) | undefined
    const requestIdleRetirement = vi.fn(
      async (): Promise<{ state: 'retiring' }> => ({ state: 'retiring' })
    )
    const onRetired = vi.fn()
    const monitor = new DrainedLegacyRetirementMonitor<string>({
      isActive: () => true,
      isEligible: () => true,
      listSessionsAndRelays: () =>
        new Promise<DrainedLegacyInventory>((resolve) => {
          resolveInventory = resolve
        }),
      requestIdleRetirement,
      onRetired
    })

    const checking = monitor.check('legacy-1')
    await vi.waitFor(() => expect(resolveInventory).toBeDefined())

    monitor.dispose()
    resolveInventory?.({ sessions: [], liveRelays: 0 })
    await checking

    expect(requestIdleRetirement).not.toHaveBeenCalled()
    expect(onRetired).not.toHaveBeenCalled()
  })

  it('skips idle retirement when target becomes inactive while listing inventory', async () => {
    let active = true
    let resolveInventory: ((inventory: DrainedLegacyInventory) => void) | undefined
    const requestIdleRetirement = vi.fn(
      async (): Promise<{ state: 'retiring' }> => ({ state: 'retiring' })
    )
    const onRetired = vi.fn()
    const monitor = new DrainedLegacyRetirementMonitor<string>({
      isActive: () => active,
      isEligible: () => true,
      listSessionsAndRelays: () =>
        new Promise<DrainedLegacyInventory>((resolve) => {
          resolveInventory = resolve
        }),
      requestIdleRetirement,
      onRetired
    })

    const checking = monitor.check('legacy-1')
    await vi.waitFor(() => expect(resolveInventory).toBeDefined())

    active = false
    monitor.forget('legacy-1')
    resolveInventory?.({ sessions: [], liveRelays: 0 })
    await checking

    expect(requestIdleRetirement).not.toHaveBeenCalled()
    expect(onRetired).not.toHaveBeenCalled()
  })

  it('still calls onRetired(target, true) when disposed during requestIdleRetirement', async () => {
    let resolveRetire: ((result: { state: 'retiring' }) => void) | undefined
    const onRetired = vi.fn()
    const monitor = new DrainedLegacyRetirementMonitor<string>({
      isActive: () => true,
      isEligible: () => true,
      listSessionsAndRelays: async () => ({ sessions: [], liveRelays: 0 }),
      requestIdleRetirement: () =>
        new Promise<{ state: 'retiring' }>((resolve) => {
          resolveRetire = resolve
        }),
      onRetired
    })

    const checking = monitor.check('legacy-1')
    await vi.waitFor(() => expect(resolveRetire).toBeDefined())

    monitor.dispose()
    resolveRetire?.({ state: 'retiring' })
    await checking

    expect(onRetired).toHaveBeenCalledWith('legacy-1', true)
  })
})
