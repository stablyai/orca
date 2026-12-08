/**
 * Hybrid file protection rules for AI agents:
 * - `soft-scrub`: blocks direct AI read/write/copy/move/delete via harness hooks while letting
 *   subprocesses (NestJS, Jest, TypeORM, dev servers) read `.env` normally, and feeds secret
 *   values into Orca's output scrubber.
 * - `hard`: hides matched files at the OS level (`bwrap` / `sandbox-exec`) surgically without
 *   forcing PID isolation or unrelated home-path hiding.
 * - `allow`: explicit exception (e.g. `.env.example`) that overrides `hard` and `soft-scrub`.
 */

export type FileProtectionMode = 'soft-scrub' | 'hard' | 'allow'

export type FileProtectionRule = {
  id: string
  pattern: string
  mode: FileProtectionMode
  enabled: boolean
  builtIn?: boolean
  description?: string
}

export type AgentSecretShieldConfig = {
  enabled: boolean
  softScrubEnabled: boolean
  isolatePid: boolean
  disabledHomeSubpaths: string[]
  fileRules: FileProtectionRule[]
}

export type HomeCredentialPathOption = {
  subpath: string
  absPath: string
  isFile: boolean
  exists: boolean
  enabled: boolean
}

import { DEFAULT_FILE_PROTECTION_RULES } from './default-file-protection-rules'

export { DEFAULT_FILE_PROTECTION_RULES } from './default-file-protection-rules'

export function createDefaultAgentSecretShieldConfig(): AgentSecretShieldConfig {
  return {
    enabled: false,
    softScrubEnabled: true,
    isolatePid: false,
    disabledHomeSubpaths: [],
    fileRules: DEFAULT_FILE_PROTECTION_RULES.map((rule) => ({ ...rule }))
  }
}

export function isFileProtectionMode(value: unknown): value is FileProtectionMode {
  return value === 'soft-scrub' || value === 'hard' || value === 'allow'
}

export function normalizeAgentSecretShieldConfig(raw: unknown): AgentSecretShieldConfig {
  const defaults = createDefaultAgentSecretShieldConfig()
  if (typeof raw !== 'object' || raw === null) {
    return defaults
  }
  const rec = raw as Record<string, unknown>
  const enabled = rec.enabled === true
  const softScrubEnabled =
    typeof rec.softScrubEnabled === 'boolean' ? rec.softScrubEnabled : defaults.softScrubEnabled
  const isolatePid = typeof rec.isolatePid === 'boolean' ? rec.isolatePid : defaults.isolatePid
  const disabledHomeSubpaths = Array.isArray(rec.disabledHomeSubpaths)
    ? [
        ...new Set(
          rec.disabledHomeSubpaths
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean)
        )
      ]
    : defaults.disabledHomeSubpaths

  let fileRules: FileProtectionRule[] = defaults.fileRules
  if (Array.isArray(rec.fileRules)) {
    const parsed: FileProtectionRule[] = []
    const seenIds = new Set<string>()
    let sawLegacyBroadSecretRule = false
    for (const item of rec.fileRules) {
      if (typeof item !== 'object' || item === null) {
        continue
      }
      const r = item as Record<string, unknown>
      const pattern = typeof r.pattern === 'string' ? r.pattern.trim() : ''
      if (!pattern || !isFileProtectionMode(r.mode)) {
        continue
      }
      const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `rule-${parsed.length + 1}`
      // Migrate the old overly broad built-in `**/*secret*` rule (which blocked `.ts` source files).
      if (id === 'builtin-hard-secrets' && pattern === '**/*secret*') {
        sawLegacyBroadSecretRule = true
        continue
      }
      if (seenIds.has(id)) {
        continue
      }
      seenIds.add(id)
      parsed.push({
        id,
        pattern,
        mode: r.mode,
        enabled: r.enabled !== false,
        ...(r.builtIn === true ? { builtIn: true } : {}),
        ...(typeof r.description === 'string' && r.description.trim()
          ? { description: r.description.trim() }
          : {})
      })
    }
    if (sawLegacyBroadSecretRule) {
      for (const def of DEFAULT_FILE_PROTECTION_RULES) {
        if (!seenIds.has(def.id)) {
          seenIds.add(def.id)
          parsed.push({ ...def })
        }
      }
    }
    fileRules = parsed
  }

  return { enabled, softScrubEnabled, isolatePid, disabledHomeSubpaths, fileRules }
}

const REGEX_META = /[.+^${}()|[\]\\]/g

function normalizePosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/\/+/g, '/')
}

/** Converts a glob pattern (`**`, `*`, `?`) into a RegExp matching POSIX paths (case-insensitive). */
export function globToRegExp(pattern: string): RegExp {
  const normalized = normalizePosixPath(pattern.trim()).replace(/^!\s*/, '')
  let regexStr = '^'
  for (let i = 0; i < normalized.length;) {
    const ch = normalized[i]!
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 3
          continue
        }
        regexStr += '.*'
        i += 2
        continue
      }
      regexStr += '[^/]*'
      i += 1
      continue
    }
    if (ch === '?') {
      regexStr += '[^/]'
      i += 1
      continue
    }
    regexStr += ch.replace(REGEX_META, '\\$&')
    i += 1
  }
  return new RegExp(`${regexStr}$`, 'i')
}

export function matchFileProtectionGlob(pattern: string, candidatePath: string): boolean {
  const trimmed = pattern.trim()
  if (!trimmed) {
    return false
  }
  const normalizedPath = normalizePosixPath(candidatePath).replace(/^\.\//, '')
  const regex = globToRegExp(trimmed)
  if (regex.test(normalizedPath)) {
    return true
  }
  if (!trimmed.includes('/')) {
    const base = normalizedPath.split('/').pop() ?? normalizedPath
    return regex.test(base)
  }
  return false
}

export type FileProtectionMatch = {
  mode: FileProtectionMode
  rule: FileProtectionRule
}

/** Evaluates a file path against enabled rules. Precedence: `allow` > `hard` > `soft-scrub`. */
export function evaluateFileProtectionPath(
  candidatePath: string,
  rules: readonly FileProtectionRule[]
): FileProtectionMatch | null {
  let hardMatch: FileProtectionRule | null = null
  let softMatch: FileProtectionRule | null = null
  for (const rule of rules) {
    if (!rule.enabled || !matchFileProtectionGlob(rule.pattern, candidatePath)) {
      continue
    }
    if (rule.mode === 'allow') {
      return { mode: 'allow', rule }
    }
    if (rule.mode === 'hard' && !hardMatch) {
      hardMatch = rule
    } else if (rule.mode === 'soft-scrub' && !softMatch) {
      softMatch = rule
    }
  }
  if (hardMatch) {
    return { mode: 'hard', rule: hardMatch }
  }
  return softMatch ? { mode: 'soft-scrub', rule: softMatch } : null
}

export { extractDotenvSecretValues } from './dotenv-secret-extract'
