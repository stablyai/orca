import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  allowsPlaintextOrcaCloudSession,
  getOrcaCloudAuthConfig,
  getOrcaPushGatewayUrl,
  isOrcaCloudDevAuthEnabled
} from './profile-cloud-auth-config'

const DEV_OVERRIDES = {
  ORCA_CLOUD_API_URL: 'http://127.0.0.1:8787',
  ORCA_CLOUD_CLIENT_ID: 'local-client',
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

  it('allows the dev overrides in an unpackaged host', () => {
    installFakeAppEnvironment({ isPackaged: () => false })

    expect(isOrcaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(true)
    expect(allowsPlaintextOrcaCloudSession(DEV_OVERRIDES)).toBe(true)
    expect(getOrcaCloudAuthConfig(DEV_OVERRIDES)).toMatchObject({
      configured: true,
      config: { apiBaseUrl: 'http://127.0.0.1:8787', clientId: 'local-client' }
    })
    expect(getOrcaCloudAuthConfig({})).toMatchObject({ configured: false })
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

  it('pins KT Identity to its own endpoints without enabling legacy cloud or relay', () => {
    expect(
      getOrcaCloudAuthConfig(
        {
          ORCA_ACCOUNT_BACKEND: 'kt-identity',
          ORCA_CLOUD_DEV_AUTH: '1',
          KT_IDENTITY_BASE_URL: 'https://identity-spoofed.example.com'
        },
        true,
        true
      )
    ).toMatchObject({
      configured: true,
      config: {
        provider: 'kt-identity',
        apiBaseUrl: 'https://login.ktyun.cc',
        sessionEndpoint: 'https://login.ktyun.cc/identity/v1/device/sessions',
        refreshEndpoint: 'https://login.ktyun.cc/identity/v1/device/token/refresh',
        capabilitiesEndpoint: 'https://orca-cloud.ktyun.cc/v1/desktop/auth/capabilities',
        relayTokenEndpoint: '',
        connectorTokenEndpoint: '',
        relayDirectorUrl: '',
        clientId: 'orca-desktop'
      }
    })
    expect(
      isOrcaCloudDevAuthEnabled({ ORCA_ACCOUNT_BACKEND: 'kt-identity', ORCA_CLOUD_DEV_AUTH: '1' })
    ).toBe(false)
    expect(getOrcaPushGatewayUrl({ ORCA_ACCOUNT_BACKEND: 'kt-identity' }, false)).toBeNull()
  })

  it('allows a loopback KT Identity only in an unpackaged host', () => {
    expect(
      getOrcaCloudAuthConfig(
        {
          ORCA_ACCOUNT_BACKEND: 'kt-identity',
          KT_IDENTITY_BASE_URL: 'http://127.0.0.1:8787'
        },
        false,
        false
      )
    ).toMatchObject({
      configured: true,
      config: {
        provider: 'kt-identity',
        apiBaseUrl: 'http://127.0.0.1:8787',
        sessionEndpoint: 'http://127.0.0.1:8787/identity/v1/device/sessions'
      }
    })
  })

  it('reads as unpackaged when no app environment is installed, as a bare Node import did', () => {
    // Test setup installs a fake environment, and there is no uninstall API.
    Reflect.deleteProperty(globalThis, Symbol.for('orca.host.appEnvironment'))
    expect(hasAppEnvironment()).toBe(false)

    expect(isOrcaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(true)
    expect(getOrcaCloudAuthConfig({})).toMatchObject({ configured: false })
  })
})
