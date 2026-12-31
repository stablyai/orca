/** Lxss registration GUID survives rename but changes on unregister/reimport, distinguishing replacement distros with reused names. */
import { runProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { decodeRegExeOutput } from '../../windows/reg-exe-output-decoding'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'

const LXSS_SUBKEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
const LXSS_KEY = `HKCU\\${LXSS_SUBKEY}`
const REG_QUERY_TIMEOUT_MS = 5_000
const GUID_SUBKEY = /\\\{([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\s*$/i
const VALUE_LINE = /^\s+(\S+)\s+REG_\w+\s+(.*?)\s*$/

export type WslDistroRegistration = {
  /** Canonical form: lowercase and unbraced, as the deployment record's `distroId` stores it. */
  id: string
  distro: string
  /** From the key's `Flags`; null when they are missing, and such a distro is not treated as WSL 1. */
  version: 1 | 2 | null
}

/** `hasUnnamed`: a distro still being installed has a key without a name; it is left out. */
export type WslDistroRegistrations = WslDistroRegistration[] & { hasUnnamed?: true }

/** Set in `Flags` when the distro runs in the WSL 2 VM. `Version` is the disk format, 2 for WSL 1 too. */
const VM_MODE_FLAG = 0x8

function wslVersionOfFlags(flags: string): 1 | 2 | null {
  if (!/^0x[0-9a-f]+$/i.test(flags)) {
    return null
  }
  return Number.parseInt(flags, 16) & VM_MODE_FLAG ? 2 : 1
}

/** Parses `reg query <Lxss> /s`; matched by shape, since the footer is localized. */
export function parseWslDistroRegistrations(output: string): WslDistroRegistrations {
  const registrations: WslDistroRegistrations = []
  let current: { id: string; distro: string | null; version: 1 | 2 | null } | null = null
  const flush = (): void => {
    if (current?.distro) {
      registrations.push({ id: current.id, distro: current.distro, version: current.version })
    } else if (current) {
      registrations.hasUnnamed = true
    }
  }
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      flush()
      const key = GUID_SUBKEY.exec(line)
      current = key?.[1] ? { id: key[1].toLowerCase(), distro: null, version: null } : null
      continue
    }
    const value = VALUE_LINE.exec(line)
    if (!current || !value) {
      continue
    }
    if (value[1] === 'DistributionName') {
      current.distro = value[2]
    } else if (value[1] === 'Flags') {
      current.version = wslVersionOfFlags(value[2])
    }
  }
  flush()
  return registrations
}

/** The Windows folder with the distro's virtual disk; null when the registry cannot be read. */
export async function readWslDistroBasePath(
  id: string,
  query: RegQuery = defaultRegQuery
): Promise<string | null> {
  const { code, stdout } = await query(['query', `${LXSS_KEY}\\{${id}}`, '/v', 'BasePath'])
  const values = stdout.split(/\r?\n/).map((line) => VALUE_LINE.exec(line))
  return (code === 0 && values.find((value) => value?.[1] === 'BasePath')?.[2]) || null
}

const DEFAULT_DISTRIBUTION_LINE = /^\s+DefaultDistribution\s+REG_SZ\s+\{?([0-9a-f-]{36})\}?\s*$/im

/** The default distro's registration GUID from the Lxss root, lowercase and unbraced; null when unset. */
export function parseDefaultWslDistroId(output: string): string | null {
  return DEFAULT_DISTRIBUTION_LINE.exec(output)?.[1]?.toLowerCase() ?? null
}

export type RegQuery = (args: string[]) => Promise<{ code: number | null; stdout: string }>

function regQuerySpec(args: string[]): ProcessSpec {
  // Read registry with reg.exe, never PowerShell, matching openssh-default-shell.
  return { program: windowsSystem32Binary('reg.exe'), args, timeoutMs: REG_QUERY_TIMEOUT_MS }
}

// reg.exe prints in the console code page (GBK on Chinese Windows), so its text is decoded from the bytes.
const defaultRegQuery: RegQuery = async (args) => {
  const result = await runProcess({ ...regQuerySpec(args), captureStdoutAsBytes: true })
  return {
    code: result.code,
    stdout: await decodeRegExeOutput(result.stdoutBytes ?? Buffer.alloc(0))
  }
}

/** Names as the registry stores them (UTF-16), so no code page can garble them; reg.exe's where the addon is missing. */
function withNativeDistroNames(registrations: WslDistroRegistrations): WslDistroRegistrations {
  let registry: ReturnType<typeof loadWindowsNativeRegistry>
  try {
    registry = loadWindowsNativeRegistry()
  } catch {
    return registrations
  }
  const named: WslDistroRegistrations = registrations.map((registration) => {
    try {
      const name = registry.getRegistryKey(registry.HK.CU, `${LXSS_SUBKEY}\\{${registration.id}}`)
        ?.DistributionName?.value
      return typeof name === 'string' && name ? { ...registration, distro: name } : registration
    } catch {
      return registration
    }
  })
  return registrations.hasUnnamed ? Object.assign(named, { hasUnnamed: true as const }) : named
}

export type LxssRegistry = { registrations: WslDistroRegistrations; defaultId: string | null }

/** Every registration plus the default's GUID; null when the registry cannot be read. */
export async function readLxssRegistry(
  query: RegQuery = defaultRegQuery
): Promise<LxssRegistry | null> {
  if (process.platform !== 'win32' && query === defaultRegQuery) {
    return null
  }
  let result: { code: number | null; stdout: string }
  try {
    result = await query(['query', LXSS_KEY, '/s'])
  } catch {
    return null
  }
  if (result.code !== 0) {
    return null
  }
  const registrations = parseWslDistroRegistrations(result.stdout)
  return {
    registrations: query === defaultRegQuery ? withNativeDistroNames(registrations) : registrations,
    defaultId: parseDefaultWslDistroId(result.stdout)
  }
}

/** Every registered distro, or null when the registry cannot be read. */
export async function readWslDistroRegistrations(
  query: RegQuery = defaultRegQuery
): Promise<WslDistroRegistrations | null> {
  return (await readLxssRegistry(query))?.registrations ?? null
}

/** The distro's registration GUID (lowercase, unbraced), or null when it is not registered or unreadable. */
export async function readWslDistroRegistryId(
  distro: string,
  query: RegQuery = defaultRegQuery
): Promise<string | null> {
  const wanted = distro.trim().toLowerCase()
  // Why twice: a busy machine can hold reg.exe past its limit, and a server started without the id refuses moves.
  const registrations =
    (await readWslDistroRegistrations(query)) ?? (await readWslDistroRegistrations(query))
  const matches = registrations?.filter(
    (registration) => registration.distro.toLowerCase() === wanted
  )
  return matches?.length === 1 ? matches[0].id : null
}

/**
 * The distro's current registered name: by its recorded GUID first (it survives a rename), else
 * by name. False when neither is registered; null when the registrations can't be read.
 */
export async function resolveWslDistroName(
  distro: string,
  distroGuid?: string,
  query: RegQuery = defaultRegQuery
): Promise<string | false | null> {
  const registrations = await readWslDistroRegistrations(query)
  if (!registrations) {
    return null
  }
  const guid = distroGuid?.trim().replace(/[{}]/g, '').toLowerCase()
  const wanted = distro.trim().toLowerCase()
  const match =
    (guid && registrations.find((entry) => entry.id === guid)) ||
    registrations.find((entry) => entry.distro.toLowerCase() === wanted)
  return match ? match.distro : false
}

/**
 * Whether the distro is registered, by name or (after a rename) by its recorded GUID; null when
 * the registrations cannot be read.
 */
export async function isWslDistroRegistered(
  distro: string,
  distroGuid?: string,
  query: RegQuery = defaultRegQuery
): Promise<boolean | null> {
  const name = await resolveWslDistroName(distro, distroGuid, query)
  return name === null ? null : name !== false
}

const SHARED_READ_TTL_MS = 30_000
const sharedReads = new Map<string, { at: number; id: Promise<string | null> }>()

/** Share one registry read within a deploy; discard afterward so unregister/reimport gets a new identity next time. */
export function readWslDistroRegistryIdShared(
  distro: string,
  now: () => number = Date.now,
  read: (distro: string) => Promise<string | null> = readWslDistroRegistryId
): Promise<string | null> {
  const key = distro.trim().toLowerCase()
  const cached = sharedReads.get(key)
  if (cached && now() - cached.at < SHARED_READ_TTL_MS) {
    return cached.id
  }
  const id = read(distro).catch(() => null)
  const entry = { at: now(), id }
  sharedReads.set(key, entry)
  // A failed read is not an answer to share: the next caller asks again.
  void id.then((answer) => {
    if (answer === null && sharedReads.get(key) === entry) {
      sharedReads.delete(key)
    }
  })
  return id
}

/** Reads the registry now and shares that answer, so a launch that follows carries it. */
export function rereadWslDistroRegistryIdShared(distro: string): Promise<string | null> {
  sharedReads.delete(distro.trim().toLowerCase())
  return readWslDistroRegistryIdShared(distro)
}
