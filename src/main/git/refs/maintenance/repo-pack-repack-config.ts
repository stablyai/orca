import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'

/** Parse Git integer config values including hex/octal prefixes and k/m/g suffixes (`parse.c:18-47`). */
export function parseGitConfigInt(value: string | null): number | null {
  if (value === null || value === '') {
    return null
  }
  const match = /^([+-]?)(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)([kmg])?$/i.exec(value)
  if (!match) {
    return null
  }
  const sign = match[1] === '-' ? -1 : 1
  const digits = match[2]
  const radix = /^0x/i.test(digits) ? 16 : digits.startsWith('0') && digits.length > 1 ? 8 : 10
  const parsed = Number.parseInt(digits, radix)
  if (!Number.isFinite(parsed)) {
    return null
  }
  const unit = match[3]?.toLowerCase()
  const multiplier = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? 1024 ** 3 : 1
  return sign * parsed * multiplier
}

export function parseGitConfigBool(value: string | null, fallbackOnInvalid: boolean): boolean {
  if (value === null) {
    return true
  }
  if (value === '') {
    return false
  }
  if (/^(?:true|yes|on)$/i.test(value)) {
    return true
  }
  if (/^(?:false|no|off)$/i.test(value)) {
    return false
  }
  const parsedInt = parseGitConfigInt(value)
  if (parsedInt !== null) {
    return parsedInt !== 0
  }
  return fallbackOnInvalid
}

export type RepackConfigGuards = {
  optedOut: boolean
  preciousObjects: boolean
  hasRepackFilter: boolean
  multiPackIndexEnabled: boolean
  isPartialClone: boolean
}

// POSIX ERE for `git config --get-regexp -z` (no PCRE `(?:...)`; remote subsections may contain dots).
export const REPACK_CONFIG_REGEXP =
  '^(maintenance\\.auto|maintenance\\.geometric-repack\\.(auto|enabled)|gc\\.auto|gc\\.autopacklimit|gc\\.repackfilter|gc\\.repackfilterto|extensions\\.preciousobjects|core\\.multipackindex|extensions\\.partialclone|remote\\..+\\.(promisor|partialclonefilter))$'
// Extended probe regexp that also captures `include.path` / `includeIf.*.path` so included config files can be stamped before admission.
export const REPACK_CONFIG_PROBE_REGEXP =
  '^(include\\.path|includeif\\..+\\.path|maintenance\\.auto|maintenance\\.geometric-repack\\.(auto|enabled)|gc\\.auto|gc\\.autopacklimit|gc\\.repackfilter|gc\\.repackfilterto|extensions\\.preciousobjects|core\\.multipackindex|extensions\\.partialclone|remote\\..+\\.(promisor|partialclonefilter))$'

/** Split `git config --show-origin --get-regexp -z` output into guard records plus file paths to re-stat before admission. */
export function parseRepackConfigWithOrigins(
  output: string,
  repoPath?: string
): {
  configOutput: string
  originConfigPaths: string[]
} {
  const fields = output.split('\0')
  const records: string[] = []
  const paths = new Set<string>()
  const resolveOrigin = (rawOrigin: string): string => {
    const pathLib =
      isWindowsAbsolutePathLike(rawOrigin) || (repoPath && isWindowsAbsolutePathLike(repoPath))
        ? win32
        : posix
    return pathLib.isAbsolute(rawOrigin) || !repoPath
      ? rawOrigin
      : pathLib.resolve(repoPath, rawOrigin)
  }
  const addIncludePath = (originPath: string | null, rawTarget: string): void => {
    const trimmed = rawTarget.trim()
    if (!trimmed) {
      return
    }
    const expanded = trimmed.startsWith('~/') ? `${homedir()}${trimmed.slice(1)}` : trimmed
    if (expanded.startsWith('~')) {
      return
    }
    const pathLib =
      isWindowsAbsolutePathLike(expanded) || (originPath && isWindowsAbsolutePathLike(originPath))
        ? win32
        : posix
    if (pathLib.isAbsolute(expanded)) {
      paths.add(expanded)
    } else if (originPath) {
      paths.add(pathLib.resolve(pathLib.dirname(originPath), expanded))
    }
  }
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const origin = fields[i] ?? ''
    const record = fields[i + 1] ?? ''
    if (!origin && !record) {
      continue
    }
    let originFilePath: string | null = null
    if (origin.startsWith('file:')) {
      const rawOrigin = origin.slice('file:'.length)
      if (rawOrigin) {
        originFilePath = resolveOrigin(rawOrigin)
        paths.add(originFilePath)
      }
    }
    const separator = record.indexOf('\n')
    const rawKey = (separator === -1 ? record : record.slice(0, separator)).trim().toLowerCase()
    if (
      rawKey === 'include.path' ||
      (rawKey.startsWith('includeif.') && rawKey.endsWith('.path'))
    ) {
      if (separator !== -1) {
        addIncludePath(originFilePath, record.slice(separator + 1))
      }
      continue
    }
    records.push(record)
  }
  return {
    configOutput: records.length > 0 ? `${records.join('\0')}\0` : '',
    originConfigPaths: [...paths]
  }
}

/** Parse `--get-regexp -z` output using last-value-wins semantics across Git config scopes. */
export function parseRepackConfigGuards(configOutput: string): RepackConfigGuards {
  let maintenanceAuto = true
  let geometricAutoDisabled = false
  let geometricEnabled = true
  let gcAutoDisabled = false
  let autoPackLimitDisabled = false
  let repackFilter = false
  let repackFilterTo = false
  let preciousObjects = false
  let multiPackIndexEnabled = true
  let partialCloneExtension = false
  let hasPromisorRemoteConfig = false

  for (const record of configOutput.split('\0')) {
    if (!record) {
      continue
    }
    const separator = record.indexOf('\n')
    const rawKey = (separator === -1 ? record : record.slice(0, separator)).trim()
    const key = rawKey.toLowerCase()
    const value = separator === -1 ? null : record.slice(separator + 1).trim()
    if (key === 'maintenance.auto') {
      maintenanceAuto = parseGitConfigBool(value, false)
    } else if (key === 'maintenance.geometric-repack.auto') {
      // In Git `odb/source-files.c:884-887`, 0 disables geometric-repack while negative values mean always run.
      const parsed = parseGitConfigInt(value)
      geometricAutoDisabled = parsed === 0
    } else if (key === 'maintenance.geometric-repack.enabled') {
      geometricEnabled = parseGitConfigBool(value, false)
    } else if (key === 'gc.auto') {
      const parsed = parseGitConfigInt(value)
      gcAutoDisabled = parsed !== null && parsed <= 0
    } else if (key === 'gc.autopacklimit') {
      const parsed = parseGitConfigInt(value)
      autoPackLimitDisabled = parsed !== null && parsed <= 0
    } else if (key === 'gc.repackfilter') {
      repackFilter = Boolean(value)
    } else if (key === 'gc.repackfilterto') {
      repackFilterTo = Boolean(value)
    } else if (key === 'extensions.preciousobjects') {
      preciousObjects = parseGitConfigBool(value, true)
    } else if (key === 'core.multipackindex') {
      multiPackIndexEnabled = parseGitConfigBool(value, false)
    } else if (key === 'extensions.partialclone') {
      partialCloneExtension = Boolean(value)
    } else if (key.startsWith('remote.') && key.endsWith('.promisor')) {
      // Git's promisor registration is additive (`promisor-remote.c:126-154`): any true record registers the remote.
      if (parseGitConfigBool(value, true)) {
        hasPromisorRemoteConfig = true
      }
    } else if (key.startsWith('remote.') && key.endsWith('.partialclonefilter')) {
      // Any configured partialclonefilter key (even empty) triggers promisor remote registration in Git.
      hasPromisorRemoteConfig = true
    }
  }
  const isPartialClone = partialCloneExtension || hasPromisorRemoteConfig
  return {
    optedOut:
      !maintenanceAuto ||
      geometricAutoDisabled ||
      !geometricEnabled ||
      gcAutoDisabled ||
      autoPackLimitDisabled,
    preciousObjects,
    hasRepackFilter: repackFilter || repackFilterTo,
    multiPackIndexEnabled,
    isPartialClone
  }
}

/** Read user opt-outs using last-value-wins semantics; supports both `-z` and line-delimited `git config --get-regexp` output. */
export function isGitAutoMaintenanceDisabled(configOutput: string): boolean {
  let maintenanceAuto = true
  let gcAutoDisabled = false
  const applyEntry = (rawKey: string, value: string | null): void => {
    const key = rawKey.trim().toLowerCase()
    if (key === 'maintenance.auto') {
      maintenanceAuto = parseGitConfigBool(value, false)
    } else if (key === 'gc.auto') {
      const parsed = parseGitConfigInt(value)
      gcAutoDisabled = parsed !== null && parsed <= 0
    }
  }
  if (configOutput.includes('\0')) {
    for (const record of configOutput.split('\0')) {
      if (!record) {
        continue
      }
      const separator = record.indexOf('\n')
      applyEntry(
        separator === -1 ? record : record.slice(0, separator),
        separator === -1 ? null : record.slice(separator + 1).trim()
      )
    }
  } else {
    for (const rawLine of configOutput.split(/\r?\n/)) {
      if (!rawLine.trim()) {
        continue
      }
      // Check separator before trimming: `maintenance.auto ` encodes empty string (false), not valueless true.
      const separator = rawLine.search(/[ \t]/)
      applyEntry(
        separator === -1 ? rawLine : rawLine.slice(0, separator),
        separator === -1 ? null : rawLine.slice(separator + 1).trim()
      )
    }
  }
  return !maintenanceAuto || gcAutoDisabled
}

/** Remove legacy `GIT_CONFIG` (which redirects `git config` probes away from `.git/config` while `git maintenance` ignores it). */
export function withoutLegacyGitConfigEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env }
  for (const key of Object.keys(next)) {
    if (key.toUpperCase() === 'GIT_CONFIG') {
      delete next[key]
    }
  }
  return next
}
