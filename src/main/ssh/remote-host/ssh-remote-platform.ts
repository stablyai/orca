export type RelayPlatform =
  | 'linux-x64'
  | 'linux-arm64'
  | 'linux-riscv64'
  | 'darwin-x64'
  | 'darwin-arm64'
  | 'win32-x64'
  | 'win32-arm64'

export function parseUnameToRelayPlatform(os: string, arch: string): RelayPlatform | null {
  const normalizedOs = os.toLowerCase().trim()
  const normalizedArch = arch.toLowerCase().trim()

  let relayOs: string | null = null
  if (normalizedOs === 'linux') {
    relayOs = 'linux'
  } else if (normalizedOs === 'darwin') {
    relayOs = 'darwin'
  } else if (
    normalizedOs === 'windows' ||
    normalizedOs === 'win32' ||
    normalizedOs.startsWith('mingw') ||
    normalizedOs.startsWith('msys')
  ) {
    relayOs = 'win32'
  }

  let relayArch: string | null = null
  if (normalizedArch === 'x86_64' || normalizedArch === 'amd64' || normalizedArch === 'x64') {
    relayArch = 'x64'
  } else if (normalizedArch === 'aarch64' || normalizedArch === 'arm64') {
    relayArch = 'arm64'
  } else if (normalizedArch === 'riscv64' && relayOs === 'linux') {
    // Only Linux ships a riscv64 server; another OS on riscv64 has no PLATFORM_INFO entry.
    relayArch = 'riscv64'
  }

  if (!relayOs || !relayArch) {
    return null
  }
  const platform = `${relayOs}-${relayArch}` as RelayPlatform
  return Object.hasOwn(PLATFORM_INFO, platform) ? platform : null
}

export type RemotePathFlavor = 'posix' | 'windows'

type RemoteCommandDialect = 'posix' | 'powershell'

type RemoteOperatingSystem = 'linux' | 'darwin' | 'win32'

type RemoteArchitecture = 'x64' | 'arm64' | 'riscv64'

export type WindowsShellEvidence = 'mingw_msys' | 'powershell_fallback' | 'unknown'

export type RemoteHostPlatform = {
  relayPlatform: RelayPlatform
  os: RemoteOperatingSystem
  arch: RemoteArchitecture
  pathFlavor: RemotePathFlavor
  commandDialect: RemoteCommandDialect
  pathSeparator: '/' | '\\'
  pathDelimiter: ':' | ';'
  windowsShellEvidence?: WindowsShellEvidence
}

const PLATFORM_INFO: Record<RelayPlatform, RemoteHostPlatform> = {
  'linux-x64': {
    relayPlatform: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    pathFlavor: 'posix',
    commandDialect: 'posix',
    pathSeparator: '/',
    pathDelimiter: ':'
  },
  'linux-arm64': {
    relayPlatform: 'linux-arm64',
    os: 'linux',
    arch: 'arm64',
    pathFlavor: 'posix',
    commandDialect: 'posix',
    pathSeparator: '/',
    pathDelimiter: ':'
  },
  'linux-riscv64': {
    relayPlatform: 'linux-riscv64',
    os: 'linux',
    arch: 'riscv64',
    pathFlavor: 'posix',
    commandDialect: 'posix',
    pathSeparator: '/',
    pathDelimiter: ':'
  },
  'darwin-x64': {
    relayPlatform: 'darwin-x64',
    os: 'darwin',
    arch: 'x64',
    pathFlavor: 'posix',
    commandDialect: 'posix',
    pathSeparator: '/',
    pathDelimiter: ':'
  },
  'darwin-arm64': {
    relayPlatform: 'darwin-arm64',
    os: 'darwin',
    arch: 'arm64',
    pathFlavor: 'posix',
    commandDialect: 'posix',
    pathSeparator: '/',
    pathDelimiter: ':'
  },
  'win32-x64': {
    relayPlatform: 'win32-x64',
    os: 'win32',
    arch: 'x64',
    pathFlavor: 'windows',
    commandDialect: 'powershell',
    pathSeparator: '\\',
    pathDelimiter: ';'
  },
  'win32-arm64': {
    relayPlatform: 'win32-arm64',
    os: 'win32',
    arch: 'arm64',
    pathFlavor: 'windows',
    commandDialect: 'powershell',
    pathSeparator: '\\',
    pathDelimiter: ';'
  }
}

export function getRemoteHostPlatform(platform: RelayPlatform): RemoteHostPlatform {
  return PLATFORM_INFO[platform]
}

export function isWindowsRemoteHost(host: RemoteHostPlatform): boolean {
  return host.os === 'win32'
}

export function normalizeWindowsRemotePath(path: string): string {
  return path.replace(/\\/g, '/')
}

export function assertSafeRemotePathSegment(segment: string, pathFlavor: RemotePathFlavor): void {
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\0')
  ) {
    throw new Error(`Unsafe remote path segment: ${JSON.stringify(segment)}`)
  }
  if (pathFlavor === 'posix') {
    return
  }

  // Reject Win32-canonicalized aliases/devices/NTFS streams that could bypass no-clobber checks.
  const normalized = normalizeWindowsRemotePath(segment)
  const deviceStem = normalized.split('.')[0]?.toUpperCase()
  if (
    normalized.includes('/') ||
    hasUnsafeWindowsPathChar(normalized) ||
    /[ .]$/u.test(normalized) ||
    /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])$/u.test(
      deviceStem ?? ''
    )
  ) {
    throw new Error(`Unsafe remote path segment: ${JSON.stringify(segment)}`)
  }
}

function hasUnsafeWindowsPathChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    if (value.charCodeAt(i) <= 31 || (char !== undefined && '<>:"|?*'.includes(char))) {
      return true
    }
  }
  return false
}

export function normalizeRemoteHome(rawHome: string, host: RemoteHostPlatform): string {
  const home = rawHome.trim()
  if (!isWindowsRemoteHost(host)) {
    return home
  }
  return trimWindowsTrailingSlashes(normalizeWindowsRemotePath(home))
}

// Index loop: /\/+$/ backtracks quadratically on long slash runs.
function trimTrailingSlashes(path: string, minLength = 0): string {
  let end = path.length
  while (end > minLength && path[end - 1] === '/') {
    end -= 1
  }
  return path.slice(0, end)
}

// Keep a drive root's slash: bare C: is drive-relative on Windows.
function trimWindowsTrailingSlashes(path: string): string {
  return trimTrailingSlashes(path, /^[a-zA-Z]:\//.test(path) ? 3 : 0)
}

function dropLastPathSegment(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf('/'), 0))
}

function hasUnsafeRemotePathChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 0 || code === 10 || code === 13) {
      return true
    }
  }
  return false
}

export function validateRemoteHome(home: string, host: RemoteHostPlatform): boolean {
  if (!home || hasUnsafeRemotePathChar(home)) {
    return false
  }
  if (host.pathFlavor === 'windows') {
    return /^[a-zA-Z]:\//.test(home) || home.startsWith('//')
  }
  return home.startsWith('/')
}

export function joinRemotePath(host: RemoteHostPlatform, ...segments: string[]): string {
  const cleaned = segments.filter(Boolean)
  if (cleaned.length === 0) {
    return ''
  }
  if (host.pathFlavor === 'windows') {
    const [first, ...rest] = cleaned.map((segment) => normalizeWindowsRemotePath(segment))
    return rest.reduce((acc, segment) => {
      const left = acc.replace(/\/+$/, '')
      const right = segment.replace(/^\/+/, '')
      return `${left}/${right}`
    }, first)
  }
  const [first, ...rest] = cleaned
  return rest.reduce((acc, segment) => {
    const left = acc.replace(/\/+$/, '')
    const right = segment.replace(/^\/+/, '')
    return `${left}/${right}`
  }, first)
}

export function remoteBasename(path: string, host: RemoteHostPlatform): string {
  const normalized = host.pathFlavor === 'windows' ? normalizeWindowsRemotePath(path) : path
  return normalized.split('/').findLast(Boolean) ?? ''
}

export function remoteDirname(path: string, host: RemoteHostPlatform): string {
  if (host.pathFlavor !== 'windows') {
    return dropLastPathSegment(trimTrailingSlashes(path)) || '/'
  }
  const trimmed = trimWindowsTrailingSlashes(normalizeWindowsRemotePath(path))
  if (/^\/\/[^/]+\/[^/]+$/.test(trimmed)) {
    return trimmed
  }
  const parent = dropLastPathSegment(trimmed)
  return /^[a-zA-Z]:$/.test(parent) ? `${parent}/` : parent
}
