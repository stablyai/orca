import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isUnreadableError } from '../../shared/secure-storage/secure-file'

export type ConfiguredQuiboOrg = {
  id: string
  name: string
  initials: string
  engineUrl: string
  engineTokenFile: string
  maxConcurrent?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

export function orgInitials(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) {
    return '?'
  }
  const lower = trimmed.toLowerCase()
  if (lower === 'quibo') {
    return 'QB'
  }
  if (lower === 'personal') {
    return 'P'
  }
  const words = trimmed.split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase()
  }
  return trimmed.slice(0, 2).toUpperCase()
}

export function orgIdFromName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'org'
  )
}

function parseOrgEntries(raw: unknown): ConfiguredQuiboOrg[] {
  let entries: unknown = raw
  if (typeof raw === 'string') {
    try {
      entries = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(entries)) {
    return []
  }
  const byName = new Map<string, ConfiguredQuiboOrg>()
  for (const record of entries) {
    if (!isRecord(record)) {
      continue
    }
    const engineUrl = String(record.engineUrl ?? '').trim()
    if (!engineUrl) {
      continue
    }
    const name = String(record.name ?? '').trim() || hostOf(engineUrl)
    if (byName.has(name)) {
      continue
    }
    const engineTokenFile = String(record.engineTokenFile ?? '').trim()
    const maxConcurrent =
      typeof record.maxConcurrent === 'number' &&
      Number.isInteger(record.maxConcurrent) &&
      record.maxConcurrent > 0
        ? record.maxConcurrent
        : undefined
    byName.set(name, {
      id: orgIdFromName(name),
      name,
      initials: orgInitials(name),
      engineUrl,
      engineTokenFile,
      ...(maxConcurrent ? { maxConcurrent } : {})
    })
  }
  return [...byName.values()]
}

async function readFactorySettings(userDataPath: string): Promise<Record<string, unknown> | null> {
  const settingsPath = join(userDataPath, 'plugins-data', 'quibo.quibo-factory', 'settings.json')
  try {
    const raw = await readFile(settingsPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : null
  } catch (error) {
    // Why: a file that exists but cannot be read must not look like "no organisation".
    if (isUnreadableError(error)) {
      throw error
    }
    return null
  }
}

export async function listConfiguredOrgs(
  userDataPath = getAppEnvironment().getPath('userData')
): Promise<ConfiguredQuiboOrg[]> {
  const settings = await readFactorySettings(userDataPath)
  if (!settings) {
    return []
  }
  const saved = parseOrgEntries(settings.organisations)
  const legacyUrl = String(settings.engineUrl ?? '').trim()
  const legacyToken = String(settings.engineTokenFile ?? '').trim()
  if (legacyUrl && !saved.some((entry) => entry.engineUrl === legacyUrl)) {
    const name = hostOf(legacyUrl)
    return [
      {
        id: orgIdFromName(name),
        name,
        initials: orgInitials(name),
        engineUrl: legacyUrl,
        engineTokenFile: legacyToken
      },
      ...saved
    ]
  }
  return saved
}

export async function readOrgEngineToken(tokenFile: string): Promise<string | null> {
  const trimmed = tokenFile.trim()
  if (!trimmed) {
    return null
  }
  const resolved = /^~[/\\]/.test(trimmed) ? join(homedir(), trimmed.slice(2)) : trimmed
  try {
    const info = await stat(resolved)
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
      return null
    }
    const content = (await readFile(resolved, 'utf8')).trim()
    return content || null
  } catch {
    return null
  }
}
