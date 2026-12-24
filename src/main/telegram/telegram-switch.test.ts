import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import {
  isTelegramConnectorEnabled,
  onTelegramConnectorSwitched,
  telegramConnectorOn
} from './telegram-switch'

const identity = {
  userId: 'user_test_telegram',
  cloudProfileId: 'cloud_test_telegram',
  email: 'tester@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }

/** `null` signs out; `undefined` signs in without the flag. */
async function setFlag(flagValue: boolean | null | undefined): Promise<void> {
  const flags: Record<string, boolean> =
    typeof flagValue === 'boolean' ? { [ORCA_CLOUD_TELEGRAM_CONNECTOR_FLAG]: flagValue } : {}
  const session = {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity,
    capabilities: { flags, refreshedAt: 1 }
  }
  observeActiveTeamSession('/orca', profile.id, flagValue === null ? undefined : session)
  await Promise.resolve()
}

describe('telegram-switch', () => {
  let prevEnv: string | undefined

  beforeEach(() => {
    prevEnv = process.env.ORCA_TELEGRAM_CONNECTOR
    delete process.env.ORCA_TELEGRAM_CONNECTOR
    initializeActiveTeamProfile('/orca', profile)
  })

  afterEach(async () => {
    await setFlag(null)
    if (prevEnv !== undefined) {
      process.env.ORCA_TELEGRAM_CONNECTOR = prevEnv
    } else {
      delete process.env.ORCA_TELEGRAM_CONNECTOR
    }
  })

  it('is on when signed out or flag absent, off when cloud sends false, and emits only on transitions', async () => {
    const seen: boolean[] = []
    const unwatch = onTelegramConnectorSwitched((on) => seen.push(on))
    try {
      await setFlag(null)
      expect(telegramConnectorOn()).toBe(true)
      await setFlag(undefined)
      expect(telegramConnectorOn()).toBe(true)
      await setFlag(true)
      expect(telegramConnectorOn()).toBe(true)
      await setFlag(false)
      expect(telegramConnectorOn()).toBe(false)
      await setFlag(false)
      expect(telegramConnectorOn()).toBe(false)
      await setFlag(null)
      expect(telegramConnectorOn()).toBe(true)
      expect(seen).toEqual([false, true])
    } finally {
      unwatch()
    }
  })

  it('keeps local ORCA_TELEGRAM_CONNECTOR=0/false opt-out off even when signed out or cloud flag is true', async () => {
    await setFlag(null)
    expect(isTelegramConnectorEnabled({ ORCA_TELEGRAM_CONNECTOR: '0' })).toBe(false)
    expect(isTelegramConnectorEnabled({ ORCA_TELEGRAM_CONNECTOR: 'false' })).toBe(false)
    await setFlag(true)
    expect(isTelegramConnectorEnabled({ ORCA_TELEGRAM_CONNECTOR: '0' })).toBe(false)
    expect(isTelegramConnectorEnabled({ ORCA_TELEGRAM_CONNECTOR: ' FALSE ' })).toBe(false)
    expect(isTelegramConnectorEnabled({ ORCA_TELEGRAM_CONNECTOR: '1' })).toBe(true)
  })
})
