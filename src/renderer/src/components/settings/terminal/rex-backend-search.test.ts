import { describe, expect, it } from 'vitest'
import { isRexBackendSettingAvailable } from './rex-backend-search'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)'
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64)'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
const ENVIRONMENT = { kind: 'environment', environmentId: 'remote' }

describe('isRexBackendSettingAvailable', () => {
  it('offers Rex for a local host on macOS and Linux clients', () => {
    expect(isRexBackendSettingAvailable({ kind: 'local' }, MAC)).toBe(true)
    expect(isRexBackendSettingAvailable(undefined, LINUX)).toBe(true)
  })

  it('follows the picked host, not the client alone', () => {
    expect(isRexBackendSettingAvailable(ENVIRONMENT, MAC)).toBe(false)
    expect(isRexBackendSettingAvailable(ENVIRONMENT, LINUX)).toBe(false)
  })

  it('hides Rex on Windows clients', () => {
    expect(isRexBackendSettingAvailable({ kind: 'local' }, WINDOWS)).toBe(false)
  })
})
