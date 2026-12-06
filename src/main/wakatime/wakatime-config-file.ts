import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DEFAULT_WAKATIME_API_URL } from '../../shared/wakatime/wakatime-types'

const WAKATIME_UUID_KEY_PATTERN =
  /^(waka_)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function getWakaTimeHomeDir(): string {
  const envHome = process.env.WAKATIME_HOME?.trim()
  if (envHome) {
    return envHome
  }
  return homedir()
}

export function getWakaTimeResourcesDir(): string {
  const envHome = process.env.WAKATIME_HOME?.trim()
  if (envHome) {
    return envHome
  }
  return join(homedir(), '.wakatime')
}

export function getWakaTimeConfigPath(): string {
  return join(getWakaTimeHomeDir(), '.wakatime.cfg')
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

/** Matches wakatime-cli config resolution: WAKATIME_HOME, ~/.wakatime.cfg, then XDG_CONFIG_HOME/wakatime/.wakatime.cfg. */
export async function resolveWakaTimeConfigPath(): Promise<string> {
  const envHome = process.env.WAKATIME_HOME?.trim()
  if (envHome) {
    return join(envHome, '.wakatime.cfg')
  }
  const legacyPath = join(homedir(), '.wakatime.cfg')
  if (await fileExists(legacyPath)) {
    return legacyPath
  }
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config')
  const xdgPath = join(xdgConfigHome, 'wakatime', '.wakatime.cfg')
  if (await fileExists(xdgPath)) {
    return xdgPath
  }
  return legacyPath
}

export function getWakaTimeInternalConfigPath(): string {
  return join(getWakaTimeResourcesDir(), 'wakatime-internal.cfg')
}

export function getWakaTimeLogPath(): string {
  return join(getWakaTimeResourcesDir(), 'wakatime.log')
}

export function normalizeWakaTimeApiUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return DEFAULT_WAKATIME_API_URL
  }
  let normalized = trimmed.replace(/\/+$/, '')
  const suffixes = [
    '/users/current/heartbeats.bulk',
    '/users/current/heartbeats',
    '/heartbeats.bulk',
    '/heartbeats',
    '/heartbeat'
  ]
  for (const suffix of suffixes) {
    if (normalized.toLowerCase().endsWith(suffix)) {
      normalized = normalized.slice(0, -suffix.length)
      break
    }
  }
  return normalized || DEFAULT_WAKATIME_API_URL
}

export function isValidWakaTimeApiKey(
  key: string,
  apiUrl: string = DEFAULT_WAKATIME_API_URL
): boolean {
  const trimmed = key.trim()
  if (!trimmed) {
    return false
  }
  const normalizedUrl = normalizeWakaTimeApiUrl(apiUrl)
  if (normalizedUrl.toLowerCase().includes('wakatime.com')) {
    return WAKATIME_UUID_KEY_PATTERN.test(trimmed)
  }
  return /^[\x21-\x7e]{8,256}$/.test(trimmed)
}

export function parseIniConfig(content: string): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {}
  let currentSection = ''
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) {
      continue
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      currentSection = line.slice(1, -1).trim().toLowerCase()
      if (!sections[currentSection]) {
        sections[currentSection] = {}
      }
      continue
    }
    const eqIndex = line.indexOf('=')
    if (eqIndex === -1 || !currentSection) {
      continue
    }
    const key = line.slice(0, eqIndex).trim().toLowerCase()
    const rawValue = line.slice(eqIndex + 1).trim()
    const quote = rawValue[0]
    const value =
      rawValue.length >= 2 &&
      (quote === '"' || quote === "'") &&
      rawValue.indexOf(quote, 1) === rawValue.length - 1
        ? rawValue.slice(1, -1)
        : rawValue
    if (key) {
      sections[currentSection][key] = value
    }
  }
  return sections
}

export async function readIniSetting(
  filePath: string,
  section: string,
  key: string
): Promise<string | null> {
  try {
    const content = await readFile(filePath, 'utf8')
    const parsed = parseIniConfig(content)
    const value = parsed[section.toLowerCase()]?.[key.toLowerCase()]
    return value !== undefined && value.length > 0 ? value : null
  } catch {
    return null
  }
}

function resolveImportedConfigPath(baseFilePath: string, rawImportPath: string): string {
  const trimmed = rawImportPath.trim().replace(/^["']|["']$/g, '')
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return isAbsolute(trimmed) ? trimmed : resolve(dirname(baseFilePath), trimmed)
}

/** Reads an INI setting and follows `[settings] import_cfg` overrides without cycling. */
export async function readIniSettingWithImports(
  filePath: string,
  section: string,
  key: string,
  visited = new Set<string>()
): Promise<string | null> {
  const normalizedPath = resolve(filePath)
  if (visited.has(normalizedPath) || visited.size >= 5) {
    return null
  }
  visited.add(normalizedPath)
  try {
    const content = await readFile(normalizedPath, 'utf8')
    const parsed = parseIniConfig(content)
    const importCfg = parsed.settings?.import_cfg
    if (importCfg) {
      const imported = await readIniSettingWithImports(
        resolveImportedConfigPath(normalizedPath, importCfg),
        section,
        key,
        visited
      )
      if (imported !== null) {
        return imported
      }
    }
    const direct = parsed[section.toLowerCase()]?.[key.toLowerCase()]
    return direct !== undefined && direct.length > 0 ? direct : null
  } catch {
    return null
  }
}

export function upsertIniSetting(
  content: string,
  section: string,
  key: string,
  value: string
): string {
  const lines = content ? content.split(/\r?\n/) : []
  const targetSection = section.toLowerCase()
  const targetKey = key.toLowerCase()
  let inSection = false
  let sectionFound = false
  let keyUpdated = false
  let insertIndex = -1

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      if (inSection && !keyUpdated) {
        insertIndex = i
      }
      inSection = trimmed.slice(1, -1).trim().toLowerCase() === targetSection
      if (inSection) {
        sectionFound = true
      }
      continue
    }
    if (inSection) {
      const eqIndex = trimmed.indexOf('=')
      if (eqIndex !== -1 && trimmed.slice(0, eqIndex).trim().toLowerCase() === targetKey) {
        lines[i] = `${key} = ${value}`
        keyUpdated = true
        break
      }
    }
  }

  if (!keyUpdated) {
    if (sectionFound) {
      if (insertIndex !== -1) {
        lines.splice(insertIndex, 0, `${key} = ${value}`)
      } else {
        lines.push(`${key} = ${value}`)
      }
    } else {
      if (lines.length > 0 && (lines.at(-1)?.trim() ?? '') !== '') {
        lines.push('')
      }
      lines.push(`[${section}]`, `${key} = ${value}`)
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export async function writeIniSetting(
  filePath: string,
  section: string,
  key: string,
  value: string
): Promise<void> {
  let content = ''
  try {
    content = await readFile(filePath, 'utf8')
  } catch {
    content = ''
  }

  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, upsertIniSetting(content, section, key, value), 'utf8')
}
