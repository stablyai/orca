import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const http1 = vi.hoisted(() => ({
  invalidateHttp1CompatibilityMarker: vi.fn(),
  writeHttp1CompatibilityMarker: vi.fn()
}))

vi.mock('../offline-access/profile-state-active-location', () => ({
  getActiveProfileStateLocation: () => ({ profileId: 'active' })
}))
vi.mock('../../../startup/network-compatibility/http1-compatibility-marker', () => http1)

import {
  GPU_PREFERENCE_MARKER_FILE,
  parseGpuPreferenceMarker,
  writeGpuPreferenceMarker
} from '../../../startup/gpu-preference/gpu-preference-marker'
import {
  invalidateActiveProfileMarker,
  syncHttp1CompatibilityMarkerAfterRollback
} from './profile-state-recovery-startup-markers'

describe('profile state recovery startup markers', () => {
  let userDataPath: string
  const gpuFor = (profileId: string): string | null =>
    parseGpuPreferenceMarker(
      readFileSync(join(userDataPath, GPU_PREFERENCE_MARKER_FILE), 'utf-8'),
      profileId
    )

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-recovery-markers-'))
    vi.clearAllMocks()
  })

  afterEach(() => {
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('recovering an inactive profile replaces its own GPU entry and leaves the HTTP/1 marker alone', () => {
    writeGpuPreferenceMarker(userDataPath, 'low-power', 'active')
    writeGpuPreferenceMarker(userDataPath, 'high-performance', 'inactive')

    invalidateActiveProfileMarker(userDataPath, 'inactive')
    expect(gpuFor('inactive')).toBeNull()
    expect(gpuFor('active')).toBe('low-power')

    const dataFile = join(userDataPath, 'restored.json')
    writeFileSync(dataFile, JSON.stringify({ settings: { gpuPreference: 'auto' } }))
    syncHttp1CompatibilityMarkerAfterRollback(userDataPath, dataFile, 'inactive')

    expect(gpuFor('inactive')).toBe('auto')
    expect(gpuFor('active')).toBe('low-power')
    expect(http1.invalidateHttp1CompatibilityMarker).not.toHaveBeenCalled()
    expect(http1.writeHttp1CompatibilityMarker).not.toHaveBeenCalled()
  })

  it('recovering the active profile refreshes both markers', () => {
    const dataFile = join(userDataPath, 'restored.json')
    writeFileSync(
      dataFile,
      JSON.stringify({
        settings: { gpuPreference: 'high-performance', electronHttp1CompatibilityMode: true }
      })
    )
    invalidateActiveProfileMarker(userDataPath, 'active')
    syncHttp1CompatibilityMarkerAfterRollback(userDataPath, dataFile, 'active')

    expect(http1.invalidateHttp1CompatibilityMarker).toHaveBeenCalledWith(userDataPath)
    expect(http1.writeHttp1CompatibilityMarker).toHaveBeenCalledWith(userDataPath, true, 'active')
    expect(gpuFor('active')).toBe('high-performance')
  })
})
