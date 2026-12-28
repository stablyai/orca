import { describe, expect, it } from 'vitest'
import { isBenignCheckFailure, isMissingUpdateManifestFailure } from './updater-fallback'

describe('updater-fallback Linux manifest classification', () => {
  it('treats missing latest-linux.yml and latest-linux-arm64.yml 404s as benign transition and fallback-eligible failures', () => {
    const linuxX64Message =
      'Cannot download "https://github.com/stablyai/orca/releases/download/v1.0.0/latest-linux.yml": HttpError: 404'
    const linuxArm64Message =
      'Cannot download "https://github.com/stablyai/orca/releases/download/v1.0.0/latest-linux-arm64.yml": HttpError: 404'

    expect(isBenignCheckFailure(linuxX64Message)).toBe(true)
    expect(isBenignCheckFailure(linuxArm64Message)).toBe(true)
    expect(isMissingUpdateManifestFailure(linuxX64Message)).toBe(true)
    expect(isMissingUpdateManifestFailure(linuxArm64Message)).toBe(true)
    expect(isMissingUpdateManifestFailure('HttpError: 500 Internal Server Error')).toBe(false)
  })
})
