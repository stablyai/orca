import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isUsageEmptyState } from '../composition/status-bar-provider-visibility'
import { resolveOwnerUsageRateLimits, type RemoteOwnerRateLimits } from './owner-usage-rate-limits'

function unavailable(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'unavailable'
  }
}

function remoteWithRequiredSettled(
  overrides: Partial<Pick<RemoteOwnerRateLimits, 'zcode' | 'muse' | 'copilot'>> = {},
  omit: { zcode?: boolean; muse?: boolean; copilot?: boolean } = {}
): RemoteOwnerRateLimits {
  return omitOptionalProviders(
    createEmptyRateLimitState({
      claude: unavailable('claude'),
      codex: unavailable('codex'),
      opencodeGo: unavailable('opencode-go'),
      kimi: unavailable('kimi'),
      minimax: unavailable('minimax'),
      grok: unavailable('grok'),
      cursor: unavailable('cursor'),
      ...overrides
    }),
    {
      zcode: omit.zcode === true,
      muse: omit.muse === true,
      copilot: omit.copilot === true
    }
  )
}

/** Drops optional providers so the object actually lacks those keys. */
function omitOptionalProviders(
  state: ReturnType<typeof createEmptyRateLimitState>,
  omit: { zcode: boolean; muse: boolean; copilot: boolean }
): RemoteOwnerRateLimits {
  const { zcode, muse, copilot, ...rest } = state
  return {
    ...rest,
    ...(omit.zcode ? {} : { zcode }),
    ...(omit.muse ? {} : { muse }),
    ...(omit.copilot ? {} : { copilot })
  }
}

function adopt(remote: RemoteOwnerRateLimits) {
  return resolveOwnerUsageRateLimits(createEmptyRateLimitState(), {
    kind: 'remote',
    ownerLabel: 'host',
    rateLimits: remote
  })
}

it('keeps omitted optional providers undefined so an old host can still show the setup CTA', () => {
  const remote = remoteWithRequiredSettled(
    {
      zcode: unavailable('zcode'),
      muse: unavailable('muse')
    },
    { copilot: true }
  )

  const adopted = adopt(remote)

  expect(adopted.copilot).toBeUndefined()
  expect(adopted.zcode?.status).toBe('unavailable')
  expect(adopted.muse?.status).toBe('unavailable')
  expect(isUsageEmptyState(adopted, {})).toBe(true)
})

it('treats an explicit null optional provider as pending and keeps a snapshot', () => {
  const zcode = unavailable('zcode')
  const muse: ProviderRateLimits = {
    provider: 'muse',
    session: null,
    weekly: null,
    updatedAt: 5,
    error: null,
    status: 'ok'
  }
  const copilot: ProviderRateLimits = {
    provider: 'copilot',
    session: null,
    weekly: null,
    updatedAt: 5,
    error: null,
    status: 'ok',
    buckets: [
      {
        name: 'AIC',
        usedPercent: 12,
        windowMinutes: 43_200,
        resetsAt: null,
        resetDescription: null
      }
    ]
  }
  const withNulls = adopt(remoteWithRequiredSettled())
  expect(withNulls.zcode).toBeNull()
  expect(withNulls.muse).toBeNull()
  expect(withNulls.copilot).toBeNull()
  expect(isUsageEmptyState(withNulls, {})).toBe(false)

  const withSnapshots = adopt(remoteWithRequiredSettled({ zcode, muse, copilot }))
  expect(withSnapshots.zcode).toBe(zcode)
  expect(withSnapshots.muse).toBe(muse)
  expect(withSnapshots.copilot).not.toBe(copilot)
  expect(withSnapshots.copilot).toMatchObject({
    provider: 'copilot',
    status: 'ok',
    session: null,
    updatedAt: 5,
    error: null,
    usageMetadata: { copilotUnconfirmed: true }
  })
  expect(withSnapshots.copilot?.buckets).toBeUndefined()
  expect(withSnapshots.copilot?.usageMetadata?.copilotLogin).toBeUndefined()
  expect(JSON.stringify(withSnapshots.copilot)).not.toContain('AIC')
})

it('leaves every omitted optional provider undefined', () => {
  const remote = remoteWithRequiredSettled({}, { zcode: true, muse: true, copilot: true })

  const adopted = adopt(remote)

  expect(adopted.zcode).toBeUndefined()
  expect(adopted.muse).toBeUndefined()
  expect(adopted.copilot).toBeUndefined()
  expect(isUsageEmptyState(adopted, {})).toBe(true)
})
