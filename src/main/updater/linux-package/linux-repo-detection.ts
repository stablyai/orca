import { constants as fsConstants } from 'node:fs'
import { open, opendir } from 'node:fs/promises'
import path from 'node:path'
import type { LinuxRootPackageType } from '#shared/updater/update-status-types'

const MAX_REPO_FILE_BYTES = 64 * 1024
const MAX_DIR_ENTRIES = 128
const OPEN_FLAGS =
  fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
const REPO_URI_PARTS_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(\/[^?#]*)?$/i
const DEBIAN_ARCH: Record<string, string> = {
  x64: 'amd64',
  ia32: 'i386',
  arm: 'armhf',
  ppc64: 'ppc64el'
}
const toDebianArch = (arch: string = process.arch): string => DEBIAN_ARCH[arch] ?? arch
const splitTokens = (value: string | undefined, sep = /\s+/): string[] =>
  (value ?? '').split(sep).filter(Boolean)

type ArchOp = readonly [op: '' | '+' | '-', values: string[]]

function matchesArchOps(ops: readonly ArchOp[], targetArch: string): boolean {
  let allowed: Set<string> | null = null
  let excluded: Set<string> | null = null
  for (const [op, values] of ops) {
    if (op === '') {
      allowed = new Set(values)
      excluded = null
    } else if (op === '+') {
      values.forEach((v) => {
        allowed?.add(v)
        excluded?.delete(v)
      })
    } else if (allowed) {
      values.forEach((v) => allowed?.delete(v))
    } else {
      excluded ??= new Set()
      values.forEach((v) => excluded?.add(v))
    }
  }
  return allowed ? allowed.has(targetArch) : !excluded?.has(targetArch)
}

function matchesAptListArch(options: string | undefined, targetArch: string): boolean {
  if (!options) {
    return true
  }
  const ops: ArchOp[] = []
  for (const token of splitTokens(options)) {
    const opt = /^arch([+-]?)=([^\s]*)$/i.exec(token)
    if (!opt) {
      continue
    }
    const op = opt[1] === '+' ? '+' : opt[1] === '-' ? '-' : ''
    ops.push([op, splitTokens(opt[2].toLowerCase(), /,/)])
  }
  return matchesArchOps(ops, targetArch)
}

function matchesDeb822Arch(fields: Map<string, string>, targetArch: string): boolean {
  const ops: ArchOp[] = []
  const base = splitTokens(fields.get('architectures')?.toLowerCase(), /[\s,]+/)
  if (base.length > 0) {
    ops.push(['', base])
  }
  for (const [key, value] of fields) {
    if (key === 'architectures-add' || key === 'architectures-remove') {
      ops.push([
        key === 'architectures-add' ? '+' : '-',
        splitTokens(value.toLowerCase(), /[\s,]+/)
      ])
    }
  }
  return matchesArchOps(ops, targetArch)
}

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
    return totalRead > MAX_REPO_FILE_BYTES ? null : buf.subarray(0, totalRead).toString('utf8')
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
  try {
    for (let inspected = 0; inspected < MAX_DIR_ENTRIES; inspected += 1) {
      const entry = await dir.read()
      if (!entry) {
        break
      }
      if (
        entry.name !== skipName &&
        entry.isFile() &&
        extensions.some((ext) => entry.name.endsWith(ext))
      ) {
        matched.push(path.join(dirPath, entry.name))
      }
    }
  } catch {
    return matched
  } finally {
    await dir.close().catch(() => undefined)
  }
  return matched
}

async function anyRepoFileMatches(
  filePaths: readonly string[],
  matches: (content: string, filePath: string) => boolean
): Promise<boolean> {
  for (const filePath of filePaths) {
    const content = await readBoundedUtf8(filePath)
    if (content !== null && matches(content, filePath)) {
      return true
    }
  }
  return false
}

/** True if any active DEB822 stanza enables stable/main binary deb packages from downloads.orca.dev/apt. */
export function hasActiveDeb822OrcaRepo(raw: string, arch?: string): boolean {
  const targetArch = toDebianArch(arch)
  let fields: Map<string, string> | null = null
  let lastKey: string | null = null

  const flush = (): boolean => {
    if (!fields) {
      return false
    }
    const enabled = fields.get('enabled')
    const active = enabled === undefined || /^(?:yes|true|1|on)$/i.test(enabled.trim())
    const matched =
      active &&
      splitTokens(fields.get('types')?.toLowerCase()).includes('deb') &&
      splitTokens(fields.get('uris')).some((uri) => matchesOrcaRepoUri(uri, '/apt')) &&
      splitTokens(fields.get('suites')).includes('stable') &&
      splitTokens(fields.get('components')).includes('main') &&
      matchesDeb822Arch(fields, targetArch)
    fields = null
    lastKey = null
    return matched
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
    lastKey = rawLine.slice(0, colon).trim().toLowerCase()
    fields ??= new Map()
    fields.set(lastKey, rawLine.slice(colon + 1).trim())
  }
  return flush()
}

/** True if any uncommented one-line APT entry enables stable/main binary deb packages from downloads.orca.dev/apt. */
export function hasActiveAptListOrcaRepo(raw: string, arch?: string): boolean {
  const targetArch = toDebianArch(arch)
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    const match = /^deb\s+(?:\[([^\]]*)\]\s+)?(\S+)\s+(\S+)\s+(.+)$/i.exec(line)
    if (!match) {
      continue
    }
    const [, options, uri, suite, rest] = match
    if (
      matchesAptListArch(options, targetArch) &&
      matchesOrcaRepoUri(uri, '/apt') &&
      suite === 'stable' &&
      splitTokens(rest).includes('main')
    ) {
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
    const matched =
      inSection &&
      (enabled === undefined || /^(?:1|true|yes|on)$/i.test(enabled.trim())) &&
      baseurls.some((uri) => matchesOrcaRepoUri(uri, '/rpm/stable'))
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
    if (/^[ \t]+/.test(rawLine) && lastKey === 'baseurl' && !trimmed.includes('=')) {
      baseurls.push(...splitTokens(trimmed, /[\s,]+/))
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
      baseurls.push(...splitTokens(value, /[\s,]+/))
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
    const dir = paths.aptSourcesDir ?? '/etc/apt/sources.list.d'
    const list = paths.aptSourcesList ?? '/etc/apt/sources.list'
    const matchApt = (content: string, filePath: string): boolean =>
      filePath.endsWith('.sources')
        ? hasActiveDeb822OrcaRepo(content)
        : hasActiveAptListOrcaRepo(content)
    if (await anyRepoFileMatches([path.join(dir, 'orca-ide.sources')], matchApt)) {
      return true
    }
    const files = await listRepoFiles(dir, ['.sources', '.list'], 'orca-ide.sources')
    return anyRepoFileMatches([...files, list], matchApt)
  }

  const dirs = [paths.yumReposDir ?? '/etc/yum.repos.d', paths.zyppReposDir ?? '/etc/zypp/repos.d']
  if (
    await anyRepoFileMatches(
      dirs.map((d) => path.join(d, 'orca-ide.repo')),
      hasActiveRpmOrcaRepo
    )
  ) {
    return true
  }
  for (const dir of dirs) {
    const files = await listRepoFiles(dir, ['.repo'], 'orca-ide.repo')
    if (await anyRepoFileMatches(files, hasActiveRpmOrcaRepo)) {
      return true
    }
  }
  return false
}
