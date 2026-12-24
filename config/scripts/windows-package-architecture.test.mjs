import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { parseDn } = require('builder-util-runtime')
const {
  applyWindowsInstallerArchiveFilter,
  getWindowsInstallerArtifactName,
  getWindowsUpdateChannelPublishOptions
} = require('../windows-package-architecture.cjs')

function loadBuilderConfigWithEnv(overrides) {
  const configPath = require.resolve('../electron-builder.config.cjs')
  const saved = new Map()
  for (const key of [
    'ORCA_WIN_HOURLY',
    'ORCA_WIN_ADHOC',
    'ORCA_HOURLY_BUILD_VERSION',
    'ORCA_ADHOC_BUILD_VERSION',
    'ORCA_WINDOWS_ARM64_BUILD'
  ]) {
    saved.set(key, process.env[key])
    delete process.env[key]
  }
  for (const [key, value] of Object.entries(overrides)) {
    process.env[key] = value
  }
  delete require.cache[configPath]
  try {
    return require(configPath)
  } finally {
    delete require.cache[configPath]
    for (const [key, value] of saved.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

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

  it('configures dual bridge publisherName for release builds and omits it on unsigned dev channels', () => {
    const releaseConfig = loadBuilderConfigWithEnv({})
    expect(releaseConfig.win.signtoolOptions.publisherName).toEqual([
      'SignPath Foundation',
      'Lovecast Inc. d/b/a Stably AI'
    ])
    expect(releaseConfig.win.verifyUpdateCodeSignature).toBeUndefined()

    // Prove electron-updater's CN-only comparison matches both SignPath and the Azure certificate subject.
    const signPathSubject = parseDn(
      'CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US'
    )
    const azureSubject = parseDn(
      'CN=Lovecast Inc. d/b/a Stably AI, O=Lovecast Inc. d/b/a Stably AI, L=San Francisco, S=California, C=US'
    )
    const publishers = releaseConfig.win.signtoolOptions.publisherName
    expect(publishers.every((name) => parseDn(name).size === 0)).toBe(true)
    expect(publishers.includes(signPathSubject.get('CN'))).toBe(true)
    expect(publishers.includes(azureSubject.get('CN'))).toBe(true)

    for (const devEnv of [
      { ORCA_WIN_HOURLY: '1', ORCA_HOURLY_BUILD_VERSION: '1.4.306-hourly.202612110100' },
      { ORCA_WIN_ADHOC: '1', ORCA_ADHOC_BUILD_VERSION: '1.4.306-adhoc.20261211010000' }
    ]) {
      const devConfig = loadBuilderConfigWithEnv(devEnv)
      expect(devConfig.win.signtoolOptions.publisherName).toBeUndefined()
      expect(devConfig.win.verifyUpdateCodeSignature).toBe(false)
    }
  })

  it('serializes updater signature JSON without PowerShell 7 depth warnings', () => {
    const patch = readFileSync(
      resolve(import.meta.dirname, '../patches/electron-updater@6.8.12.patch'),
      'utf8'
    )
    const match = patch.match(/^\+\s+const command = `([^`]+)`;$/m)
    expect(match, 'electron-updater signature command patch is missing').not.toBeNull()
    if (process.platform !== 'win32') {
      return
    }

    const shells = ['powershell.exe']
    if (spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0) {
      shells.push('pwsh')
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath')
    )
    // cmd.exe strips the outer quotes that electron-updater needs for execFile({ shell: true }).
    const command = match[1]
      .replace('${tempUpdateFile}', 'C:/Windows/System32/notepad.exe')
      .replace(/^"|"$/g, '')
    for (const shell of shells) {
      const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
        encoding: 'utf8',
        env
      })
      expect(result.status, `${shell} stderr: ${result.stderr}`).toBe(0)
      const signature = JSON.parse(result.stdout)
      expect(signature.Status).toBe(0)
      expect(signature.Path.toLowerCase()).toContain('notepad.exe')
      expect(signature.SignerCertificate.Subject).toContain('Microsoft Windows')
    }
  })
})
