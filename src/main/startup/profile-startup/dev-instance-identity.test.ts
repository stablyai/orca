import { describe, expect, it } from 'vitest'
import { getDevInstanceIdentity } from './dev-instance-identity'

describe('desktop instance identity', () => {
  it('keeps packaged and development names and app ids in separate namespaces', () => {
    const packaged = getDevInstanceIdentity(false)

    expect(packaged).toMatchObject({
      name: 'Kairo',
      appName: 'Kairo',
      appUserModelId: 'io.saelix.kairo',
      isDev: false
    })

    const dev = getDevInstanceIdentity(true, {
      KAIRO_DEV_REPO_ROOT: '/src/kairo',
      ORCA_DEV_BRANCH: 'main'
    })

    expect(dev.name).toBe('Kairo: main')
    expect(dev.appName).toBe('Kairo Dev')
    expect(dev.appUserModelId).toMatch(/^io\.saelix\.kairo\.dev\.[0-9a-f]{10}$/)
    expect(dev.appUserModelId).not.toBe(packaged.appUserModelId)
  })
})
