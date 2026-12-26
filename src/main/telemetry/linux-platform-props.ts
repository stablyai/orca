import { open } from 'node:fs/promises'
import {
  LINUX_DISTRO_IDS,
  type LinuxDistroId,
  type LinuxPackageTypeTelemetry
} from '../../shared/telemetry/schemas/telemetry-app-event-schemas'
import {
  readLinuxPackageType,
  type LinuxPackageType
} from '../updater/linux-package/linux-update-package-type'

const OS_RELEASE_MAX_BYTES = 16 * 1024
const DEFAULT_OS_RELEASE_PATHS = ['/etc/os-release', '/usr/lib/os-release'] as const
const SYNTHETIC_DISTRO_IDS = new Set<LinuxDistroId>([
  'other_debian',
  'other_rhel',
  'other_suse',
  'other_arch',
  'unlisted',
  'unreadable'
])
const DIRECT_LINUX_DISTRO_IDS = new Set<string>(
  LINUX_DISTRO_IDS.filter((id) => !SYNTHETIC_DISTRO_IDS.has(id))
)

export type LinuxAppOpenedProps = {
  linux_package_type: LinuxPackageTypeTelemetry
  linux_distro_id: LinuxDistroId
  linux_repo_configured?: boolean
}

let memoizedRead: Promise<LinuxAppOpenedProps> | undefined

export const mapLinuxPackageTypeTelemetry = (
  packageType: LinuxPackageType
): LinuxPackageTypeTelemetry => (packageType === 'non-root' ? 'appimage' : packageType)

function unquoteOsReleaseValue(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
  }
  return s.length >= 2 && s.startsWith("'") && s.endsWith("'") ? s.slice(1, -1) : s
}

/** Parses /etc/os-release text without ever executing it, mapping ID and ID_LIKE to the closed allowlist. */
export function parseLinuxOsRelease(raw: string): LinuxDistroId {
  let id = ''
  let idLike = ''
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const eq = trimmed.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = trimmed.slice(0, eq).trim()
    if (key === 'ID') {
      id = unquoteOsReleaseValue(trimmed.slice(eq + 1))
        .trim()
        .toLowerCase()
    } else if (key === 'ID_LIKE') {
      idLike = unquoteOsReleaseValue(trimmed.slice(eq + 1))
        .trim()
        .toLowerCase()
    }
  }
  if (DIRECT_LINUX_DISTRO_IDS.has(id)) {
    return id as LinuxDistroId
  }
  const tokens = idLike.split(/\s+/)
  if (tokens.some((t) => t === 'debian' || t === 'ubuntu')) {
    return 'other_debian'
  }
  if (tokens.some((t) => t === 'rhel' || t === 'fedora' || t === 'centos')) {
    return 'other_rhel'
  }
  if (tokens.some((t) => t === 'suse' || t === 'opensuse' || t === 'sles' || t === 'sled')) {
    return 'other_suse'
  }
  return tokens.some((t) => t === 'arch' || t === 'archlinux') ? 'other_arch' : 'unlisted'
}

async function readBoundedTextFile(filePath: string): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    const buffer = Buffer.allocUnsafe(OS_RELEASE_MAX_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, OS_RELEASE_MAX_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

async function computeLinuxAppOpenedProps(options?: {
  osReleasePaths?: readonly string[]
  packageType?: LinuxPackageType
}): Promise<LinuxAppOpenedProps> {
  const paths = options?.osReleasePaths ?? DEFAULT_OS_RELEASE_PATHS
  const readDistro = async (): Promise<LinuxDistroId> => {
    for (const candidate of paths) {
      const content = await readBoundedTextFile(candidate)
      if (content !== null) {
        return parseLinuxOsRelease(content)
      }
    }
    return 'unreadable'
  }
  const [rawPackageType, linux_distro_id] = await Promise.all([
    options?.packageType !== undefined
      ? Promise.resolve(options.packageType)
      : readLinuxPackageType(),
    readDistro()
  ])
  const linux_package_type = mapLinuxPackageTypeTelemetry(rawPackageType)
  return {
    linux_package_type,
    linux_distro_id,
    // Wired to live APT/RPM repo detection in a follow-up PR.
    ...(linux_package_type === 'deb' || linux_package_type === 'rpm'
      ? { linux_repo_configured: false }
      : {})
  }
}

/** Memoised async read of Linux package format and distro identity for app_opened. */
export function readLinuxAppOpenedProps(options?: {
  platform?: NodeJS.Platform
  osReleasePaths?: readonly string[]
  packageType?: LinuxPackageType
}): Promise<LinuxAppOpenedProps | undefined> {
  if ((options?.platform ?? process.platform) !== 'linux') {
    return Promise.resolve(undefined)
  }
  if (options && ('osReleasePaths' in options || 'packageType' in options)) {
    return computeLinuxAppOpenedProps(options)
  }
  memoizedRead ??= computeLinuxAppOpenedProps()
  return memoizedRead
}

/** Strips renderer-supplied Linux platform properties off Linux so callers cannot spoof them. */
export function stripNonLinuxAppOpenedProps(
  props: Readonly<Record<string, unknown>>,
  platform: NodeJS.Platform = process.platform
): Record<string, unknown> {
  if (platform === 'linux') {
    return { ...props }
  }
  const { linux_package_type: _p, linux_distro_id: _d, linux_repo_configured: _r, ...rest } = props
  return rest
}
