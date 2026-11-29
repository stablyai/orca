import { afterEach, describe, expect, it, vi } from 'vitest'
import { PRODUCT_NAME } from '../../../../shared/app-lifecycle/identity/product-identity'
import { getOrcaUserDataPath, resolveOrcaManagedCodexHomePath } from './codex-home-paths'

describe('Codex offline hook profile resolution', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('uses the Kairo profile pinned by an offline hook', () => {
    vi.stubEnv('ORCA_USER_DATA_PATH', '/tmp/kairo-profile')
    expect(getOrcaUserDataPath()).toBe('/tmp/kairo-profile')
    expect(resolveOrcaManagedCodexHomePath()).toBe('/tmp/kairo-profile/codex-runtime-home/home')
  })

  it('falls back to a Kairo userData name, never Kairo', () => {
    vi.stubEnv('ORCA_USER_DATA_PATH', '')
    if (process.platform === 'linux') {
      vi.stubEnv('XDG_CONFIG_HOME', '/tmp/kairo-config')
      expect(getOrcaUserDataPath()).toBe(`/tmp/kairo-config/${PRODUCT_NAME}`)
    }
    expect(getOrcaUserDataPath().split(/[\\/]/).at(-1)).toBe(PRODUCT_NAME)
  })
})
