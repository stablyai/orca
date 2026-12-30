import { constants as fsConstants } from 'node:fs'
import { open, opendir } from 'node:fs/promises'
import path from 'node:path'
import type { LinuxRootPackageType } from '#shared/updater/update-status-types'

const MAX_REPO_FILE_BYTES = 64 * 1024
const MAX_DIR_ENTRIES = 128
const OPEN_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
const REPO_URI_PARTS_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(\/[^?#]*)?$/i

function matchesOrcaRepoUri(uri: string, expectedPath: '/apt' | '/rpm/stable'): boolean {
  const match = REPO_URI_PARTS_RE.exec(uri)
  if (!match) {
    return false
  }
  const [, scheme, host, pathname = ''] = match
  return (
    scheme.toLowerCase() === 'https' &&
    host.toLowerCase() === 'downloads.orca.dev' &&
    (pathname === expectedPath || pathname === `${expectedPath}/`)
  )
}

export type LinuxRepoDetectionPaths = {
  aptSourcesDir?: string
  aptSourcesList?: string
  yumReposDir?: string
  zyppReposDir?: string
}

async function readBoundedUtf8(filePath: string): Promise<string | null> {
  const handle = await open(filePath, OPEN_FLAGS).catch(() => null)
  if (!handle) {
    return null
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > MAX_REPO_FILE_BYTES) {
      return null
    }
    const buf = Buffer.allocUnsafe(MAX_REPO_FILE_BYTES + 1)
    let totalRead = 0
    while (totalRead <= MAX_REPO_FILE_BYTES) {
      const { bytesRead } = await handle.read(buf, totalRead, buf.length - totalRead, totalRead)
      if (bytesRead === 0) {
        break
      }
      totalRead += bytesRead
    }
    if (totalRead > MAX_REPO_FILE_BYTES) {
      return null
    }
    return buf.subarray(0, totalRead).toString('utf8')
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

async function listRepoFiles(
  dirPath: string,
  extensions: readonly string[],
  skipName?: string
): Promise<string[]> {
  const dir = await opendir(dirPath).catch(() => null)
  if (!dir) {
    return []
  }
  const matched: string[] = []
  let inspected = 0
  try {
    while (inspected < MAX_DIR_ENTRIES) {
      const entry = await dir.read()
      if (!entry) {
        break
      }
      inspected += 1
      if (
        entry.name === skipName ||
        !entry.isFile() ||
        !extensions.some((ext) => entry.name.endsWith(ext))
      ) {
        continue
      }
      matched.push(path.join(dirPath, entry.name))
    }
  } catch {
    return matched
  } finally {
    await dir.close().catch(() => undefined)
  }
  return matched
}

/** True if any active DEB822 stanza enables stable/main binary deb packages from downloads.orca.dev/apt. */
export function hasActiveDeb822OrcaRepo(raw: string): boolean {
  let fields: Map<string, string> | null = null
  let lastKey: string | null = null

  const flush = (): boolean => {
    if (!fields) {
      return false
    }
    const enabled = fields.get('enabled')
    const active = enabled === undefined || /^(?:yes|true|1|on)$/i.test(enabled.trim())
    const types = (fields.get('types') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const uris = (fields.get('uris') ?? '').split(/\s+/).filter(Boolean)
    const suites = (fields.get('suites') ?? '').split(/\s+/).filter(Boolean)
    const components = (fields.get('components') ?? '').split(/\s+/).filter(Boolean)
    fields = null
    lastKey = null
    return (
      active &&
      types.includes('deb') &&
      uris.some((uri) => matchesOrcaRepoUri(uri, '/apt')) &&
      suites.includes('stable') &&
      components.includes('main')
    )
  }

  for (const rawLine of raw.split(/\r?\n/)) {
    if (/^\s*#/.test(rawLine)) {
      continue
    }
    if (rawLine.trim().length === 0) {
      if (flush()) {
        return true
      }
      continue
    }
    if (/^[ \t]+/.test(rawLine) && fields && lastKey) {
      fields.set(lastKey, `${fields.get(lastKey) ?? ''} ${rawLine.trim()}`.trim())
      continue
    }
    const colon = rawLine.indexOf(':')
    if (colon <= 0) {
      continue
    }
    const key = rawLine.slice(0, colon).trim().toLowerCase()
    const value = rawLine.slice(colon + 1).trim()
    fields ??= new Map()
    fields.set(key, value)
    lastKey = key
  }
  return flush()
}

/** True if any uncommented one-line APT entry enables stable/main binary deb packages from downloads.orca.dev/apt. */
export function hasActiveAptListOrcaRepo(raw: string): boolean {
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) {
      continue
    }
    const match = /^deb\s+(?:\[[^\]]*\]\s+)?(\S+)\s+(\S+)\s+(.+)$/i.exec(line)
    if (!match) {
      continue
    }
    const [, uri, suite, rest] = match
    const components = rest.trim().split(/\s+/)
    if (matchesOrcaRepoUri(uri, '/apt') && suite === 'stable' && components.includes('main')) {
      return true
    }
  }
  return false
}

/** True if any enabled INI section in a yum/dnf/zypper .repo file points to downloads.orca.dev/rpm/stable. */
export function hasActiveRpmOrcaRepo(raw: string): boolean {
  let inSection = false
  let enabled: string | undefined
  const baseurls: string[] = []
  let lastKey: string | null = null

  const flush = (): boolean => {
    if (!inSection) {
      return false
    }
    const active = enabled === undefined || /^(?:1|true|yes|on)$/i.test(enabled.trim())
    const matched = active && baseurls.some((uri) => matchesOrcaRepoUri(uri, '/rpm/stable'))
    inSection = false
    enabled = undefined
    baseurls.length = 0
    lastKey = null
    return matched
  }

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) {
      continue
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (flush()) {
        return true
      }
      inSection = true
      continue
    }
    if (!inSection) {
      continue
    }
    if (/^[ \t]+/.test(rawLine) && lastKey === 'baseurl') {
      baseurls.push(...trimmed.split(/[\s,]+/).filter(Boolean))
      continue
    }
    const eq = trimmed.indexOf('=')
    if (eq <= 0) {
      lastKey = null
      continue
    }
    const key = trimmed.slice(0, eq).trim().toLowerCase()
    const value = trimmed.slice(eq + 1).trim()
    lastKey = key
    if (key === 'enabled') {
      enabled = value
    } else if (key === 'baseurl') {
      baseurls.push(...value.split(/[\s,]+/).filter(Boolean))
    }
  }
  return flush()
}

/** Live async detection of an enabled Orca APT or RPM repo without spawning package managers. */
export async function isLinuxRepoConfigured(
  packageType: LinuxRootPackageType,
  paths: LinuxRepoDetectionPaths = {}
): Promise<boolean> {
  if (packageType === 'deb') {
    const aptSourcesDir = paths.aptSourcesDir ?? '/etc/apt/sources.list.d'
    const aptSourcesList = paths.aptSourcesList ?? '/etc/apt/sources.list'
    const primary = await readBoundedUtf8(path.join(aptSourcesDir, 'orca-ide.sources'))
    if (primary !== null && hasActiveDeb822OrcaRepo(primary)) {
      return true
    }
    const files = await listRepoFiles(aptSourcesDir, ['.sources', '.list'], 'orca-ide.sources')
    for (const filePath of files) {
      const content = await readBoundedUtf8(filePath)
      if (content === null) {
        continue
      }
      const matched = filePath.endsWith('.sources')
        ? hasActiveDeb822OrcaRepo(content)
        : hasActiveAptListOrcaRepo(content)
      if (matched) {
        return true
      }
    }
    const mainList = await readBoundedUtf8(aptSourcesList)
    return mainList !== null && hasActiveAptListOrcaRepo(mainList)
  }

  const repoDirs = [
    paths.yumReposDir ?? '/etc/yum.repos.d',
    paths.zyppReposDir ?? '/etc/zypp/repos.d'
  ]
  for (const dirPath of repoDirs) {
    const primary = await readBoundedUtf8(path.join(dirPath, 'orca-ide.repo'))
    if (primary !== null && hasActiveRpmOrcaRepo(primary)) {
      return true
    }
  }
  for (const dirPath of repoDirs) {
    const files = await listRepoFiles(dirPath, ['.repo'], 'orca-ide.repo')
    for (const filePath of files) {
      const content = await readBoundedUtf8(filePath)
      if (content !== null && hasActiveRpmOrcaRepo(content)) {
        return true
      }
    }
  }
  return false
}
