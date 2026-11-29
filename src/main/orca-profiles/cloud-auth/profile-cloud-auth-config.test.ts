import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  allowsPlaintextOrcaCloudSession,
  getOrcaCloudAuthConfig,
  getOrcaPushGatewayUrl,
  isOrcaCloudDevAuthEnabled
} from './profile-cloud-auth-config'
import { ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE } from '../../../shared/orca-cloud-policy'

const DEV_OVERRIDES = {
  NODE_ENV: 'development',
  ORCA_CLOUD_API_URL: 'http://127.0.0.1:8787',
  ORCA_CLOUD_CLIENT_ID: 'local-client',
  ORCA_CLOUD_DEV_AUTH: '1',
  ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION: '1',
  ORCA_PUSH_GATEWAY_URL: 'http://127.0.0.1:9000',
  ORCA_CLOUD_AUTH_TOKEN: 'dev-token'
}

describe('Kairo refuses every Orca-hosted cloud path', () => {
  afterEach(() => installFakeAppEnvironment())

  it('ignores cloud environment overrides in packaged builds', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(isOrcaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(false)
    expect(allowsPlaintextOrcaCloudSession(DEV_OVERRIDES)).toBe(false)
    expect(getOrcaCloudAuthConfig(DEV_OVERRIDES)).toEqual({
      configured: false,
      setupMessage: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    })
    expect(getOrcaPushGatewayUrl(DEV_OVERRIDES)).toBeNull()
    expect(getOrcaCloudAuthConfig({})).toEqual({
      configured: false,
      setupMessage: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    })
  })

  it('ignores cloud environment overrides in unpackaged builds', () => {
    installFakeAppEnvironment({ isPackaged: () => false })

    expect(isOrcaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(false)
    expect(allowsPlaintextOrcaCloudSession(DEV_OVERRIDES)).toBe(false)
    expect(getOrcaCloudAuthConfig(DEV_OVERRIDES)).toEqual({
      configured: false,
      setupMessage: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    })
    expect(getOrcaPushGatewayUrl(DEV_OVERRIDES)).toBeNull()
  })

  it('reads as unpackaged when no app environment is installed, and still refuses cloud', () => {
    // Test setup installs a fake environment, and there is no uninstall API.
    Reflect.deleteProperty(globalThis, Symbol.for('orca.host.appEnvironment'))
    expect(hasAppEnvironment()).toBe(false)

    expect(isOrcaCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(false)
    expect(getOrcaCloudAuthConfig(DEV_OVERRIDES)).toEqual({
      configured: false,
      setupMessage: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
    })
  })
})
