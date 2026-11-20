import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  allowsPlaintextOrcaCloudSession,
  getOrcaCloudAuthConfig,
  getOrcaPushGatewayUrl,
  isOrcaCloudDevAuthEnabled
} from './profile-cloud-auth-config'

const DEV_OVERRIDES = {
  ORCA_CLOUD_API_URL: 'http://127.0.0.1:8787',
  ORCA_CLOUD_CLIENT_ID: 'local-client',
  ORCA_RELAY_URL: 'http://127.0.0.1:9000',
  ORCA_CLOUD_DEV_AUTH: '1',
  ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION: '1'
}

describe('Orca cloud auth config read from the installed app environment', () => {
  afterEach(() => installFakeAppEnvironment())

  it('refuses dev auth, plaintext sessions and HTTP endpoints in a packaged host', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(isOrcaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(false)
    expect(allowsPlaintextOrcaCloudSession(DEV_OVERRIDES)).toBe(false)
    expect(getOrcaCloudAuthConfig(DEV_OVERRIDES)).toEqual({
      configured: false,
      setupMessage: 'Orca Cloud sign-in is not configured for this build.'
    })
    expect(getOrcaPushGatewayUrl({ ORCA_PUSH_GATEWAY_URL: 'http://127.0.0.1:9000' })).toBe(
      'https://push.onorca.dev'
    )
    expect(getOrcaCloudAuthConfig({})).toMatchObject({
      configured: true,
      config: { apiBaseUrl: 'https://login.onorca.dev', clientId: 'orca-desktop' }
    })
  })

  it('ignores ORCA_CLOUD_* env overrides in a packaged managed host', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(
      getOrcaCloudAuthConfig(
        {
          ORCA_CLOUD_API_URL: 'https://spoofed.example.com',
          ORCA_CLOUD_CLIENT_ID: 'spoofed-client'
        },
        true,
        true
      )
    ).toMatchObject({
      configured: true,
      config: {
        apiBaseUrl: 'https://login.onorca.dev',
        authorizeEndpoint: 'https://login.onorca.dev/v1/desktop/auth/authorize',
        clientId: 'orca-desktop'
      }
    })
  })
})

it('resolves environment overrides before the enabled saved server and production defaults', () => {
  const saved = {
    enabled: true,
    authServerUrl: 'https://auth.example.test',
    clientId: 'self-hosted',
    relayDirectorUrl: 'https://relay.example.test'
  }
  expect(getOrcaCloudAuthConfig({}, true, false, saved)).toMatchObject({
    configured: true,
    config: {
      apiBaseUrl: 'https://auth.example.test',
      clientId: 'self-hosted',
      relayDirectorUrl: 'https://relay.example.test'
    }
  })
  expect(
    getOrcaCloudAuthConfig(
      {
        ORCA_CLOUD_API_URL: 'https://env.example.test',
        ORCA_CLOUD_CLIENT_ID: 'environment',
        ORCA_RELAY_URL: 'https://env-relay.example.test'
      },
      true,
      false,
      saved
    )
  ).toMatchObject({
    configured: true,
    config: {
      apiBaseUrl: 'https://env.example.test',
      clientId: 'environment',
      relayDirectorUrl: 'https://env-relay.example.test'
    }
  })
  expect(getOrcaCloudAuthConfig({}, true, false, { ...saved, enabled: false })).toMatchObject({
    configured: true,
    config: {
      apiBaseUrl: 'https://login.onorca.dev',
      clientId: 'orca-desktop',
      relayDirectorUrl: 'https://relay.onorca.dev'
    }
  })
  expect(getOrcaCloudAuthConfig({}, true, true, saved)).toMatchObject({
    config: { apiBaseUrl: 'https://login.onorca.dev', relayDirectorUrl: 'https://relay.onorca.dev' }
  })
})

it('requires a complete environment server triple and never fills missing fields from saved settings', () => {
  const saved = {
    enabled: true,
    authServerUrl: 'https://custom-auth.example.test',
    clientId: 'custom-client',
    relayDirectorUrl: 'https://custom-relay.example.test'
  }
  expect(
    getOrcaCloudAuthConfig({ ORCA_RELAY_URL: 'https://relay.onorca.dev' }, true, false, saved)
  ).toMatchObject({ configured: false })
  expect(
    getOrcaCloudAuthConfig({ ORCA_CLOUD_API_URL: 'https://env-auth.example.test' }, false, false, saved)
  ).toMatchObject({ configured: false })
  expect(
    getOrcaCloudAuthConfig(
      { ORCA_CLOUD_API_URL: 'https://env-auth.example.test', ORCA_CLOUD_CLIENT_ID: 'env-client' },
      true,
      false,
      saved
    )
  ).toMatchObject({ configured: false })
  expect(
    getOrcaCloudAuthConfig(
      {
        ORCA_CLOUD_API_URL: 'https://env-auth.example.test',
        ORCA_CLOUD_CLIENT_ID: 'env-client',
        ORCA_RELAY_URL: 'https://env-relay.example.test'
      },
      false,
      false,
      saved
    )
  ).toMatchObject({
    configured: true,
    config: {
      apiBaseUrl: 'https://env-auth.example.test',
      clientId: 'env-client',
      relayDirectorUrl: 'https://env-relay.example.test'
    }
  })
  expect(getOrcaCloudAuthConfig({}, false, false, undefined)).toMatchObject({ configured: false })
})
