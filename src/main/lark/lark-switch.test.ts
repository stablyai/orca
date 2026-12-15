import { afterEach, beforeEach, describe, expect, it } from 'vitest'
<<<<<<< HEAD
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { TOPO_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/topo-profiles/topo-cloud-capabilities'
import { createDefaultLocalTopoProfile } from '../../shared/topo-profiles/topo-profiles'
=======
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../topo-profiles/cloud-auth/active-team-capabilities'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'

const identity = {
  userId: 'user_test_lark',
  cloudProfileId: 'cloud_test_lark',
  email: 'tester@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalTopoProfile(1), cloud: identity }

/** `null` signs out; `undefined` signs in without the flag. */
async function setFlag(flagValue: boolean | null | undefined): Promise<void> {
  const flags: Record<string, boolean> =
<<<<<<< HEAD
    flagValue === undefined ? {} : { [TOPO_CLOUD_LARK_CONNECTOR_FLAG]: flagValue }
  return {
=======
    typeof flagValue === 'boolean' ? { [ORCA_CLOUD_LARK_CONNECTOR_FLAG]: flagValue } : {}
  const session = {
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity,
    capabilities: { flags, refreshedAt: 1 }
  }
<<<<<<< HEAD
}

async function setFlag(flagValue: boolean | null | undefined): Promise<void> {
  observeActiveTeamSession(
    '/topo',
    profile.id,
    flagValue === null ? undefined : makeSession(flagValue)
  )
=======
  observeActiveTeamSession('/orca', profile.id, flagValue === null ? undefined : session)
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  await Promise.resolve()
}

describe('lark-switch', () => {
  beforeEach(() => {
<<<<<<< HEAD
    savedEnv = process.env.TOPO_TEST_LARK_CONNECTOR
    delete process.env.TOPO_TEST_LARK_CONNECTOR
    initializeActiveTeamProfile('/topo', profile)
=======
    initializeActiveTeamProfile('/orca', profile)
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  })

  afterEach(async () => {
    await setFlag(null)
<<<<<<< HEAD
    if (savedEnv !== undefined) {
      process.env.TOPO_TEST_LARK_CONNECTOR = savedEnv
    } else {
      delete process.env.TOPO_TEST_LARK_CONNECTOR
    }
  })

  it('defaults OFF and only turns ON when the cloud allowlist flag is true', async () => {
    expect(larkConnectorOn()).toBe(false)

    await setFlag(undefined)
    expect(larkConnectorOn()).toBe(false)

    await setFlag(false)
    expect(larkConnectorOn()).toBe(false)

    await setFlag(true)
    expect(larkConnectorOn()).toBe(true)

    await setFlag(null)
    expect(larkConnectorOn()).toBe(false)
  })

  it('notifies listeners only on actual on/off transitions', async () => {
    const transitions: boolean[] = []
    const stop = onLarkConnectorSwitched((on) => transitions.push(on))
    try {
      await setFlag(false)
      await setFlag(true)
      await setFlag(true)
      await setFlag(false)
      expect(transitions).toEqual([true, false])
    } finally {
      stop()
    }
  })

  it('never enables via the test switch in a packaged build', () => {
    const slot = Symbol.for('topo.host.appEnvironment')
    const before = Object.getOwnPropertyDescriptor(globalThis, slot)
    process.env.TOPO_TEST_LARK_CONNECTOR = '1'
=======
  })

  it('is on by default and off only while Orca Cloud sends the flag as false', async () => {
    const seen: boolean[] = []
    const unwatch = onLarkConnectorSwitched((on) => seen.push(on))
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    try {
      await setFlag(null)
      expect(larkConnectorOn()).toBe(true)
      await setFlag(undefined)
      expect(larkConnectorOn()).toBe(true)
      await setFlag(true)
      expect(larkConnectorOn()).toBe(true)
      await setFlag(false)
      expect(larkConnectorOn()).toBe(false)
      await setFlag(false)
      expect(larkConnectorOn()).toBe(false)
      await setFlag(null)
      expect(larkConnectorOn()).toBe(true)
      expect(seen).toEqual([false, true])
    } finally {
<<<<<<< HEAD
      Object.defineProperty(
        globalThis,
        slot,
        before ?? { value: undefined, writable: true, configurable: true }
      )
      delete process.env.TOPO_TEST_LARK_CONNECTOR
=======
      unwatch()
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    }
  })
})
