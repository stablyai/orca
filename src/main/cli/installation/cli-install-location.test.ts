import { describe, expect, it } from 'vitest'
import type { CliInstallStatus } from '../../../shared/cli/cli-install-types'
import { CliInstallLocation } from './cli-install-location'

class CommandPathProbe extends CliInstallLocation {
  protected inspectSymlink(): Promise<CliInstallStatus> {
    throw new Error('not used: this probe only resolves command paths')
  }

  protected isLinuxAppImage(): boolean {
    return false
  }

  resolveCommandPathForTest(): string | null {
    return this.resolveCommandPath()
  }

  resolveCommandNameForTest(): string {
    return this.commandName
  }
}

function probe(platform: NodeJS.Platform, isPackaged: boolean): CommandPathProbe {
  return new CommandPathProbe({
    platform,
    isPackaged,
    userDataPath: '/home/me/.config/Kairo',
    resourcesPath: '/opt/Kairo/resources',
    execPath: '/opt/Kairo/kairo',
    appPath: '/opt/Kairo/resources/app.asar',
    homePath: '/home/me',
    // Forward slashes keep the probe readable on any host; the installer joins with the host path API.
    localAppDataPath: 'C:/Users/me/AppData/Local',
    processPathEnv: '',
    // The host's real /usr/local/bin decides the packaged macOS path; pin the empty-slot fallback.
    defaultMacCommandPath: '/home/me/.local/bin/kairo'
  })
}

describe('CLI command path identity', () => {
  it('installs only Kairo-named commands on every platform', () => {
    expect(probe('linux', true).resolveCommandPathForTest()).toBe('/home/me/.local/bin/kairo')
    expect(probe('darwin', true).resolveCommandPathForTest()).toBe('/home/me/.local/bin/kairo')
    expect(probe('win32', true).resolveCommandPathForTest()).toBe(
      'C:/Users/me/AppData/Local/Programs/Kairo/bin/kairo.cmd'
    )
  })

  it('gives development builds their own command, never the production one', () => {
    expect(probe('linux', false).resolveCommandPathForTest()).toBe('/home/me/.local/bin/kairo-dev')
    expect(probe('darwin', false).resolveCommandPathForTest()).toBe('/usr/local/bin/kairo-dev')
    expect(probe('win32', false).resolveCommandPathForTest()).toBe(
      'C:/Users/me/AppData/Local/Programs/Kairo Dev/bin/kairo-dev.cmd'
    )
  })

  it('never resolves to an executable name Kairo owns', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      for (const isPackaged of [true, false]) {
        const commandPath = probe(platform, isPackaged).resolveCommandPathForTest() ?? ''
        expect(commandPath.toLowerCase()).not.toMatch(/[\\/]orca(?:-ide|-dev)?(?:\.cmd)?$/)
      }
    }
  })

  it('reports the resolved command name the installer uses', () => {
    expect(probe('linux', true).resolveCommandNameForTest()).toBe('kairo')
    expect(probe('win32', true).resolveCommandNameForTest()).toBe('kairo.cmd')
    expect(probe('linux', false).resolveCommandNameForTest()).toBe('kairo-dev')
  })
})
