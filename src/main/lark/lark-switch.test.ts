import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'

const identity = {
  userId: 'user_test_lark',
  cloudProfileId: 'cloud_test_lark',
  email: 'tester@example.test',
  linkedAt: 1
}
const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }

function makeSession(flagValue?: boolean) {
  const flags: Record<string, boolean> =
    flagValue === undefined ? {} : { [ORCA_CLOUD_LARK_CONNECTOR_FLAG]: flagValue }
  return {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresAt: 2,
    identity,
    capabilities: {
      flags,
      refreshedAt: 1
    }
  }
}

async function setFlag(flagValue: boolean | null | undefined): Promise<void> {
  observeActiveTeamSession(
    '/orca',
    profile.id,
    flagValue === null ? undefined : makeSession(flagValue)
  )
  await Promise.resolve()
}

describe('lark-switch', () => {
  let savedEnv: string | undefined

  beforeEach(() => {
    savedEnv = process.env.ORCA_TEST_LARK_CONNECTOR
    delete process.env.ORCA_TEST_LARK_CONNECTOR
    initializeActiveTeamProfile('/orca', profile)
  })

  afterEach(async () => {
    await setFlag(null)
    if (savedEnv !== undefined) {
      process.env.ORCA_TEST_LARK_CONNECTOR = savedEnv
    } else {
      delete process.env.ORCA_TEST_LARK_CONNECTOR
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
    const slot = Symbol.for('orca.host.appEnvironment')
    const before = Object.getOwnPropertyDescriptor(globalThis, slot)
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    try {
      expect(larkConnectorOn()).toBe(true)
      setAppEnvironment({
        getPath: () => tmpdir(),
        getAppPath: () => tmpdir(),
        getVersion: () => '0.0.0',
        isPackaged: () => true,
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
      expect(larkConnectorOn()).toBe(false)
    } finally {
      Object.defineProperty(
        globalThis,
        slot,
        before ?? { value: undefined, writable: true, configurable: true }
      )
      delete process.env.ORCA_TEST_LARK_CONNECTOR
    }
  })
})
