import { describe, expect, it } from 'vitest'
import { accountOwnerFor } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { usageAreaSurface } from '../../../../../shared/agent-usage/display/usage-machine'
import {
  buildStatusBarUsageSettings,
  isUsageEmptyState
} from '../composition/status-bar-provider-visibility'
import {
  isOwnerReturnToLocal,
  mapProviders,
  resolveOwnerUsageRateLimits
} from './owner-usage-rate-limits'

function settledUnavailable(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable'
  }
}

function settledUnavailableRateLimits(): RateLimitState {
  return createEmptyRateLimitState(
    mapProviders((key) =>
      settledUnavailable(
        key === 'opencodeGo'
          ? 'opencode-go'
          : key === 'mistralVibe'
            ? 'mistral-vibe'
            : key === 'fireworksNexus'
              ? 'fireworks-nexus'
              : key
      )
    )
  )
}

function omitKeys<K extends keyof RateLimitState>(
  state: RateLimitState,
  keys: readonly K[]
): RateLimitState {
  const copy = { ...state }
  for (const key of keys) {
    Reflect.deleteProperty(copy, key)
  }
  return copy
}

it('treats only a remote-to-local owner change as a return to this device', () => {
  const local = accountOwnerFor({ kind: 'local' }, null)
  const remote = accountOwnerFor({ kind: 'environment', environmentId: 'mini' }, null)
  const otherRemote = accountOwnerFor({ kind: 'environment', environmentId: 'studio' }, null)
  const wsl = accountOwnerFor({ kind: 'environment', environmentId: 'wsl' }, 'Ubuntu')

  expect(isOwnerReturnToLocal(remote, local)).toBe(true)
  expect(isOwnerReturnToLocal(local, local)).toBe(false)
  expect(isOwnerReturnToLocal(local, remote)).toBe(false)
  expect(isOwnerReturnToLocal(remote, otherRemote)).toBe(false)
  expect(isOwnerReturnToLocal(remote, null)).toBe(false)
  expect(isOwnerReturnToLocal(null, local)).toBe(false)
  expect(isOwnerReturnToLocal(remote, wsl)).toBe(false)
  expect(isOwnerReturnToLocal(wsl, local)).toBe(false)
})

describe('resolveOwnerUsageRateLimits older remote snapshot compatibility', () => {
  it('settles provider fields omitted by older remote hosts as unavailable so the setup prompt still shows', () => {
    const olderRemote = omitKeys(settledUnavailableRateLimits(), ['mistralVibe', 'deepseek'])
    const resolved = resolveOwnerUsageRateLimits(createEmptyRateLimitState(), {
      kind: 'remote',
      ownerLabel: 'Build Box',
      rateLimits: olderRemote
    })

    expect(resolved.mistralVibe).toEqual({
      provider: 'mistral-vibe',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'unavailable'
    })
    expect(resolved.deepseek?.status).toBe('unavailable')

    const usageSettings = buildStatusBarUsageSettings({
      rateLimits: resolved,
      settings: null,
      remoteOwned: true,
      isWslOwner: false,
      detectedAgentIds: null
    })
    const empty = isUsageEmptyState(resolved, usageSettings)
    expect(empty).toBe(true)
    expect(usageAreaSurface({ pickedMachine: null, empty, hasMeters: false })).toBe('empty')
  })

  it('does not add not-set-up placeholders for providers omitted by an older remote host', () => {
    const localWithGemini = createEmptyRateLimitState({
      gemini: {
        provider: 'gemini',
        session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
        weekly: null,
        updatedAt: 100,
        error: null,
        status: 'ok'
      }
    })
    const olderRemote = omitKeys(settledUnavailableRateLimits(), ['gemini', 'mistralVibe'])
    const resolved = resolveOwnerUsageRateLimits(localWithGemini, {
      kind: 'remote',
      ownerLabel: 'Older Host',
      rateLimits: olderRemote
    })

    expect(resolved.gemini?.status).toBe('unavailable')
    expect(resolved.gemini?.usageMetadata?.ownerNotSetUp).toBeUndefined()
    expect(resolved.mistralVibe?.status).toBe('unavailable')
  })

  it('keeps an explicit null slot from a current remote host pending so setup does not flash early', () => {
    const currentRemotePendingVibe = {
      ...settledUnavailableRateLimits(),
      mistralVibe: null
    }
    const resolved = resolveOwnerUsageRateLimits(createEmptyRateLimitState(), {
      kind: 'remote',
      ownerLabel: 'Current Host',
      rateLimits: currentRemotePendingVibe
    })

    expect(resolved.mistralVibe).toBeNull()

    const usageSettings = buildStatusBarUsageSettings({
      rateLimits: resolved,
      settings: null,
      remoteOwned: true,
      isWslOwner: false,
      detectedAgentIds: null
    })
    const empty = isUsageEmptyState(resolved, usageSettings)
    expect(empty).toBe(false)
    expect(usageAreaSurface({ pickedMachine: null, empty, hasMeters: false })).toBe('none')
  })

  it('keeps remote-pending loading and settles omitted fields on lastKnown unverifiable snapshots', () => {
    const pending = resolveOwnerUsageRateLimits(createEmptyRateLimitState(), {
      kind: 'remote-pending'
    })
    const pendingSettings = buildStatusBarUsageSettings({
      rateLimits: pending,
      settings: null,
      remoteOwned: true,
      isWslOwner: false,
      detectedAgentIds: null
    })
    expect(pending.mistralVibe?.status).toBe('fetching')
    expect(isUsageEmptyState(pending, pendingSettings)).toBe(false)

    const olderLastKnown = omitKeys(settledUnavailableRateLimits(), ['mistralVibe'])
    const unverifiable = resolveOwnerUsageRateLimits(createEmptyRateLimitState(), {
      kind: 'remote-unverifiable',
      ownerLabel: 'Build Box',
      reason: 'unreachable',
      lastKnown: olderLastKnown
    })
    expect(unverifiable.mistralVibe?.status).toBe('unavailable')
    expect(unverifiable.mistralVibe?.usageMetadata?.unverifiableOwner).toBeUndefined()
  })
})
