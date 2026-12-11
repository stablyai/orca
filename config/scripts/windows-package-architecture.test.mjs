import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  applyWindowsInstallerArchiveFilter,
  getWindowsInstallerArtifactName,
  getWindowsUpdateChannelPublishOptions
} = require('../windows-package-architecture.cjs')

describe('Windows package architecture', () => {
  it('gives native ARM64 installers a distinct name', () => {
    expect(getWindowsInstallerArtifactName({ ORCA_WINDOWS_ARM64_BUILD: '1' })).toBe(
      'orca-windows-setup-arm64.${ext}'
    )
    expect(getWindowsInstallerArtifactName({})).toBe('orca-windows-setup.${ext}')
  })

  it('publishes native ARM64 installers on their own update channel', () => {
    expect(getWindowsUpdateChannelPublishOptions({ ORCA_WINDOWS_ARM64_BUILD: '1' })).toEqual({
      channel: 'latest-arm64'
    })
    expect(getWindowsUpdateChannelPublishOptions({})).toEqual({})
  })

  it('keeps arm64 binaries decodable by the NSIS installer extractor on x64 and arm64 builds', () => {
    const arm64Env = { ORCA_WINDOWS_ARM64_BUILD: '1' }
    applyWindowsInstallerArchiveFilter(arm64Env)
    expect(arm64Env.ELECTRON_BUILDER_7Z_FILTER).toBe('BCJ2')

    const x64Env = {}
    applyWindowsInstallerArchiveFilter(x64Env)
    expect(x64Env.ELECTRON_BUILDER_7Z_FILTER).toBe('BCJ2')

    const customEnv = { ELECTRON_BUILDER_7Z_FILTER: 'BCJ' }
    applyWindowsInstallerArchiveFilter(customEnv)
    expect(customEnv.ELECTRON_BUILDER_7Z_FILTER).toBe('BCJ')
  })
})
