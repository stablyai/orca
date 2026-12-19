import { join } from 'node:path'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { stripTrailingComment } from '../../pty/shell-startup/shell-startup-env'
import { AGENT_DIR_MAX_LENGTH } from './plugin-hook-directories'

const WINDOWS_ABS_RE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/])/i
const MAX_STARTUP_VAR_LINES = 64
const POSIX_ASSIGN_RE = /^(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/
const FISH_SET_RE =
  /^set[ \t]+(?:(?:-[gxlUf]+|--(?:global|export|universal|local|function))[ \t]+)*([A-Za-z_][A-Za-z0-9_]*)[ \t]+(.+)$/
const STRICT_WORD_SEGMENT_RE = /'[^'\\]*'|"[^"\\`]*"|\$\{HOME\}|[^\s'"\\`;&|<>(){}*?[\]~]+/gy
const POSIX_HOME_VAR_RE = /\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g
const FISH_HOME_VAR_RE = /\$HOME(?![A-Za-z0-9_])/g

export function validateFootprintAgentDir(
  raw: string | undefined,
  home: string,
  isWindows: boolean
): string | null {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed.length > AGENT_DIR_MAX_LENGTH || raw?.includes('\0')) {
    return null
  }
  const expanded = expandLeadingHomePath(trimmed, home)
  if (expanded.length > AGENT_DIR_MAX_LENGTH) {
    return null
  }
  const valid = isWindows ? WINDOWS_ABS_RE.test(expanded) : expanded.startsWith('/')
  return valid ? expanded : null
}

export function validateFootprintOmpConfigDir(
  raw: string | undefined,
  home: string
): string | null {
  const trimmed = raw?.trim()
  if (
    !trimmed ||
    trimmed.length > AGENT_DIR_MAX_LENGTH ||
    trimmed.includes('\0') ||
    /^[\\/]/.test(trimmed) ||
    /^[a-z]:/i.test(trimmed) ||
    trimmed.split(/[\\/]/).includes('..')
  ) {
    return null
  }
  return join(home, trimmed, 'agent')
}

function expandStrictShellWord(raw: string, home: string, isFish: boolean): string | undefined {
  if (!raw || raw.includes('\0')) {
    return undefined
  }
  const hasTilde = raw[0] === '~'
  if (hasTilde && raw.length > 1 && raw[1] !== '/') {
    return undefined
  }
  const body = hasTilde ? raw.slice(1) : raw
  if (!body) {
    return home
  }
  const segments = body.match(STRICT_WORD_SEGMENT_RE)
  if (!segments || segments.join('') !== body) {
    return undefined
  }
  const homeRe = isFish ? FISH_HOME_VAR_RE : POSIX_HOME_VAR_RE
  let out = hasTilde ? home : ''
  for (const segment of segments) {
    if (segment.startsWith("'")) {
      out += segment.slice(1, -1)
      continue
    }
    const text = segment.startsWith('"') ? segment.slice(1, -1) : segment
    if (text.replace(homeRe, '').includes('$')) {
      return undefined
    }
    out += text.replace(homeRe, () => home)
  }
  return out || undefined
}

function parseStrictStartupAssignment(
  line: string,
  home: string
): { name: string; value: string } | undefined {
  const posixMatch = POSIX_ASSIGN_RE.exec(line)
  const fishMatch = posixMatch ? null : FISH_SET_RE.exec(line)
  const match = posixMatch ?? fishMatch
  if (!match) {
    return undefined
  }
  const raw = stripTrailingComment(match[2])
    .trimEnd()
    .replace(/[ \t]*;$/, '')
    .trimEnd()
  const value = expandStrictShellWord(raw, home, fishMatch !== null)
  return value ? { name: match[1], value } : undefined
}

export type ScannedVarDirs = { dirs: Set<string>; subdir?: string }

export function createStartupHomeChecker(
  home: string,
  homeVarGlobalRe: RegExp,
  scannedByVar: ReadonlyMap<string, ScannedVarDirs>,
  scannedPiExtensionDirs: ReadonlySet<string>,
  keyOf: (file: string) => string
): (text: string) => boolean {
  const isScannedAssignment = (name: string, value: string): boolean => {
    if (name === 'PI_CONFIG_DIR') {
      const agentDir = validateFootprintOmpConfigDir(value, home)
      return agentDir !== null && scannedPiExtensionDirs.has(keyOf(join(agentDir, 'extensions')))
    }
    const entry = scannedByVar.get(name)
    if (
      !entry ||
      !value.startsWith('/') ||
      value.length > AGENT_DIR_MAX_LENGTH ||
      value.split('/').includes('..')
    ) {
      return false
    }
    return entry.dirs.has(keyOf(entry.subdir ? join(value, entry.subdir) : value))
  }
  return (text: string): boolean => {
    let matches = 0
    let offset = 0
    while (offset < text.length) {
      homeVarGlobalRe.lastIndex = offset
      const match = homeVarGlobalRe.exec(text)
      if (!match) {
        return false
      }
      const lineStart = text.lastIndexOf('\n', match.index) + 1
      const nl = text.indexOf('\n', match.index)
      const lineEnd = nl === -1 ? text.length : nl
      offset = lineEnd + 1
      matches += 1
      if (matches > MAX_STARTUP_VAR_LINES) {
        return true
      }
      const line = text.slice(lineStart, lineEnd).trim()
      if (line.startsWith('#')) {
        continue
      }
      const parsed = parseStrictStartupAssignment(line, home)
      if (!parsed || !isScannedAssignment(parsed.name, parsed.value)) {
        return true
      }
    }
    return false
  }
}
