import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appOpenedSchema } from '../../shared/telemetry/schemas/telemetry-app-event-schemas'
import {
  mapLinuxPackageTypeTelemetry,
  parseLinuxOsRelease,
  readLinuxAppOpenedProps,
  readLinuxDistroId,
  stripNonLinuxAppOpenedProps
} from './linux-platform-props'

const tempDirs: string[] = []
const ORIGINAL_PLATFORM = process.platform

function writeOsRelease(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-os-release-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'os-release')
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: ORIGINAL_PLATFORM })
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

  it('parses os-release in linear time without regex backtracking on long whitespace, CRLF, quotes, or absent keys', () => {
    const start = performance.now()
    expect(parseLinuxOsRelease(`ID_LIKE="debian${' '.repeat(16000)} fedora"\n`)).toBe(
      'other_debian'
    )
    expect(performance.now() - start).toBeLessThan(50)

    expect(parseLinuxOsRelease('ID_LIKE="debian"\r\nID="Ubuntu"\r\n')).toBe('ubuntu')
    expect(parseLinuxOsRelease("# ID=ubuntu\r\n\r\n  ID = 'fedora'  \r\n")).toBe('fedora')
    expect(parseLinuxOsRelease('ID="custom-os"\r\nID_LIKE="ubuntu debian"\r\n')).toBe(
      'other_debian'
    )
    expect(parseLinuxOsRelease('NAME="Custom Linux"\r\nVERSION_ID="1.0"\r\n')).toBe('unlisted')
    expect(parseLinuxOsRelease('')).toBe('unlisted')
  })

  it('falls back across os-release paths, handles unreadable files, and validates app_opened props', async () => {
    const fallbackFile = writeOsRelease('ID=fedora\nVERSION_ID=41\n')
    const missingFile = join(tmpdir(), `orca-missing-os-release-${Date.now()}`)

    await expect(readLinuxDistroId([missingFile, fallbackFile])).resolves.toBe('fedora')
    await expect(readLinuxDistroId([missingFile])).resolves.toBe('unreadable')
    expect(mapLinuxPackageTypeTelemetry('non-root')).toBe('appimage')
    expect(mapLinuxPackageTypeTelemetry('deb')).toBe('deb')
    expect(
      appOpenedSchema.safeParse({
        linux_package_type: 'deb',
        linux_distro_id: 'fedora',
        linux_repo_configured: false
      }).success
    ).toBe(true)

    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(await readLinuxAppOpenedProps()).toBeUndefined()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    expect(await readLinuxAppOpenedProps()).toBeUndefined()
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
