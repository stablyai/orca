import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appOpenedSchema } from '../../shared/telemetry/schemas/telemetry-app-event-schemas'
import {
  parseLinuxOsRelease,
  readLinuxAppOpenedProps,
  stripNonLinuxAppOpenedProps
} from './linux-platform-props'

const tempDirs: string[] = []

function writeOsRelease(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-os-release-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'os-release')
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('linux-platform-props', () => {
  it('maps allowlisted IDs and ID_LIKE ecosystem fallbacks without executing shell syntax', () => {
    expect(parseLinuxOsRelease('NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n')).toBe('ubuntu')
    expect(parseLinuxOsRelease('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\n')).toBe(
      'opensuse-tumbleweed'
    )
    expect(parseLinuxOsRelease("ID='omarchy'\nID_LIKE=arch\n")).toBe('omarchy')
    expect(parseLinuxOsRelease('ID=mx\nID_LIKE=debian\n')).toBe('other_debian')
    expect(parseLinuxOsRelease('ID=ol\nID_LIKE="fedora rhel"\n')).toBe('other_rhel')
    expect(parseLinuxOsRelease('ID=opensuse-microos\nID_LIKE="suse"\n')).toBe('other_suse')
    expect(parseLinuxOsRelease('ID=steamos\nID_LIKE=arch\n')).toBe('other_arch')
    expect(parseLinuxOsRelease('ID=slackware\n')).toBe('unlisted')
    // Never allow synthetic bucket names or shell substitutions through the direct ID allowlist.
    expect(parseLinuxOsRelease('ID=unreadable\n')).toBe('unlisted')
    expect(parseLinuxOsRelease('ID="$(touch /tmp/should-not-run)"\n')).toBe('unlisted')
  })

  it('falls back across os-release paths, handles unreadable files, and formats package-type props', async () => {
    const fallbackFile = writeOsRelease('ID=fedora\nVERSION_ID=41\n')
    const missingFile = join(tmpdir(), `orca-missing-os-release-${Date.now()}`)

    const debProps = await readLinuxAppOpenedProps({
      platform: 'linux',
      osReleasePaths: [missingFile, fallbackFile],
      packageType: 'deb'
    })
    expect(debProps).toEqual({
      linux_package_type: 'deb',
      linux_distro_id: 'fedora',
      linux_repo_configured: false
    })
    expect(appOpenedSchema.safeParse(debProps).success).toBe(true)

    const appImageProps = await readLinuxAppOpenedProps({
      platform: 'linux',
      osReleasePaths: [fallbackFile],
      packageType: 'non-root'
    })
    expect(appImageProps).toEqual({
      linux_package_type: 'appimage',
      linux_distro_id: 'fedora'
    })
    expect('linux_repo_configured' in appImageProps!).toBe(false)

    const unreadableProps = await readLinuxAppOpenedProps({
      platform: 'linux',
      osReleasePaths: [missingFile],
      packageType: 'unusable'
    })
    expect(unreadableProps).toEqual({
      linux_package_type: 'unusable',
      linux_distro_id: 'unreadable'
    })

    expect(await readLinuxAppOpenedProps({ platform: 'darwin' })).toBeUndefined()
    expect(await readLinuxAppOpenedProps({ platform: 'win32' })).toBeUndefined()
  })

  it('strips Linux app_opened properties on non-Linux platforms and preserves them on Linux', () => {
    const sample = {
      nth_repo_added: 1,
      linux_package_type: 'deb',
      linux_distro_id: 'ubuntu',
      linux_repo_configured: false
    }
    expect(stripNonLinuxAppOpenedProps(sample, 'darwin')).toEqual({ nth_repo_added: 1 })
    expect(stripNonLinuxAppOpenedProps(sample, 'win32')).toEqual({ nth_repo_added: 1 })
    expect(stripNonLinuxAppOpenedProps(sample, 'linux')).toEqual(sample)
  })
})
