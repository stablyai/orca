import { open } from 'node:fs/promises'
import {
  LINUX_DIRECT_DISTRO_IDS,
  type LinuxDistroId,
  type LinuxPackageTypeTelemetry
} from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import {
  knownLinuxPackageType,
  readLinuxPackageType,
  type LinuxPackageType
} from '../updater/linux-package/linux-update-package-type'
import { isLinuxRepoConfigured } from '../updater/linux-package/linux-repo-detection'

const OS_RELEASE_MAX_BYTES = 16 * 1024
const DIRECT_IDS = new Map<string, LinuxDistroId>(LINUX_DIRECT_DISTRO_IDS.map((id) => [id, id]))
const FAMILIES: readonly [RegExp, LinuxDistroId][] = [
  [/^(?:debian|ubuntu)$/, 'other_debian'],
  [/^(?:rhel|fedora|centos)$/, 'other_rhel'],
  [/^(?:suse|opensuse|sles|sled)$/, 'other_suse'],
  [/^(?:arch|archlinux)$/, 'other_arch']
]
export type LinuxAppOpenedProps = {
  linux_package_type: LinuxPackageTypeTelemetry
  linux_distro_id: LinuxDistroId
  linux_repo_configured?: boolean
}
let memoizedRead: Promise<LinuxAppOpenedProps> | undefined

export const mapLinuxPackageTypeTelemetry = (t: LinuxPackageType): LinuxPackageTypeTelemetry =>
  t === 'non-root' ? 'appimage' : t

/** Empty off Linux and until the package type has been read. */
export const linuxPackageTypeProps = (): Partial<
  Pick<LinuxAppOpenedProps, 'linux_package_type'>
> => {
  const known = process.platform === 'linux' ? knownLinuxPackageType() : undefined
  return known ? { linux_package_type: mapLinuxPackageTypeTelemetry(known) } : {}
}

/** Parses /etc/os-release text without executing it, mapping ID and ID_LIKE to the closed allowlist. */
export function parseLinuxOsRelease(raw: string): LinuxDistroId {
  const f: Record<string, string> = {}
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = line.slice(0, eq).trim()
    if (key !== 'ID' && key !== 'ID_LIKE') {
      continue
    }
    let val = line.slice(eq + 1).trim()
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
    } else if (val.length >= 2 && val.startsWith("'") && val.endsWith("'")) {
      val = val.slice(1, -1)
    }
    f[key] = val.toLowerCase()
  }
  return (
    DIRECT_IDS.get(f.ID ?? '') ??
    (f.ID_LIKE ?? '')
      .split(/\s+/)
      .map((t) => FAMILIES.find(([re]) => re.test(t))?.[1])
      .find(Boolean) ??
    'unlisted'
  )
}

export async function readLinuxDistroId(
  paths: readonly string[] = ['/etc/os-release', '/usr/lib/os-release']
): Promise<LinuxDistroId> {
  for (const p of paths) {
    const h = await open(p, 'r').catch(() => null)
    if (!h) {
      continue
    }
    try {
      const buf = Buffer.allocUnsafe(OS_RELEASE_MAX_BYTES)
      const { bytesRead } = await h.read(buf, 0, OS_RELEASE_MAX_BYTES, 0)
      return parseLinuxOsRelease(buf.subarray(0, bytesRead).toString('utf8'))
    } catch {
      // Try next os-release path.
    } finally {
      await h.close().catch(() => undefined)
    }
  }
  return 'unreadable'
}

export const readLinuxAppOpenedProps = (): Promise<LinuxAppOpenedProps | undefined> =>
  process.platform !== 'linux'
    ? Promise.resolve(undefined)
    : (memoizedRead ??= Promise.all([readLinuxPackageType(), readLinuxDistroId()]).then(
        async ([raw, linux_distro_id]) => {
          const linux_package_type = mapLinuxPackageTypeTelemetry(raw)
          return {
            linux_package_type,
            linux_distro_id,
            ...(raw === 'deb' || raw === 'rpm'
              ? { linux_repo_configured: await isLinuxRepoConfigured(raw) }
              : {})
          }
        }
      ))

export const stripNonLinuxAppOpenedProps = (
  props: Readonly<Record<string, unknown>>,
  platform: NodeJS.Platform = process.platform
): Record<string, unknown> => {
  const { linux_package_type: _p, linux_distro_id: _d, linux_repo_configured: _r, ...rest } = props
  return platform === 'linux' ? { ...props } : rest
}
