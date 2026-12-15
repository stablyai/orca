import { readFileSync, realpathSync, statSync } from 'node:fs'
import { resolveRealPathSync } from '../../../../shared/file-access/real-path-sync'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { normalizeRuntimePathSeparators } from '../../../../shared/file-access/cross-platform-path'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'

export type GitMarkerScanResult =
  | { status: 'valid'; rootPath: string }
  | { status: 'absent' | 'invalid' }

/** Filesystem fallback for genuine Git metadata when git cannot answer cleanly. */
export function scanGitMarkerSync(path: string): GitMarkerScanResult {
  const realPath = resolveRealPathSync(path)
  if (realPath && realPath !== path) {
    const lexicalScan = scanGitMarkerAncestorsSync(path)
    const realPathScan = scanGitMarkerAncestorsSync(realPath)
    if (
      lexicalScan.status === 'valid' &&
      realPathScan.status === 'valid' &&
      pathsReferToSameEntry(lexicalScan.rootPath, realPathScan.rootPath)
    ) {
      // Why: preserve lexical spellings, but let a cross-repo symlink bind to its real target.
      return lexicalScan
    }
    return realPathScan
  }
  return scanGitMarkerAncestorsSync(path)
}

function scanGitMarkerAncestorsSync(path: string): GitMarkerScanResult {
  for (const candidate of ancestorDirectories(path)) {
    if (!isInsideDotGitMarker(candidate, path)) {
      const worktreeMarker = scanWorktreeMarkerSync(candidate)
      if (worktreeMarker.status !== 'absent') {
        return worktreeMarker
      }
    }
    if (hasValidBareRepoMarkerSync(candidate)) {
      return { status: 'valid', rootPath: candidate }
    }
  }
  return { status: 'absent' }
}

function ancestorDirectories(path: string): string[] {
  const directories: string[] = []
  let current = path
  while (true) {
    directories.push(current)
    const parent = dirname(current)
    if (parent === current) {
      return directories
    }
    current = parent
  }
}

function isInsideDotGitMarker(rootPath: string, targetPath: string): boolean {
  const relativePath = relative(rootPath, targetPath)
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    return false
  }
  const firstSegment = relativePath.split(/[\\/]+/)[0]
  if (firstSegment === '.git') {
    return true
  }
  if (firstSegment.toLowerCase() !== '.git') {
    return false
  }
  return pathsReferToSameEntry(join(rootPath, firstSegment), join(rootPath, '.git'))
}

function pathsReferToSameEntry(leftPath: string, rightPath: string): boolean {
  try {
    const leftStat = statSync(leftPath)
    const rightStat = statSync(rightPath)
    if (leftStat.ino !== 0 && leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino) {
      return true
    }
    const leftRealPath = normalizeRuntimePathSeparators(realpathSync.native(leftPath))
    const rightRealPath = normalizeRuntimePathSeparators(realpathSync.native(rightPath))
    return process.platform === 'win32'
      ? leftRealPath.toLowerCase() === rightRealPath.toLowerCase()
      : leftRealPath === rightRealPath
  } catch {
    return false
  }
}

function scanWorktreeMarkerSync(worktreePath: string): GitMarkerScanResult {
  const dotGit = join(worktreePath, '.git')
  let marker: ReturnType<typeof statSync>
  try {
    marker = statSync(dotGit)
  } catch {
    return { status: 'absent' }
  }

  if (marker.isDirectory()) {
    return hasValidGitDirectorySync(dotGit)
      ? { status: 'valid', rootPath: worktreePath }
      : { status: 'invalid' }
  }
  if (marker.isFile()) {
    let gitDir: string | null
    try {
      gitDir = parseGitdirFile(worktreePath, readFileSync(dotGit, 'utf8'))
    } catch {
      return { status: 'invalid' }
    }
    return gitDir !== null && hasValidGitDirectorySync(gitDir)
      ? { status: 'valid', rootPath: worktreePath }
      : { status: 'invalid' }
  }
  return { status: 'invalid' }
}

function parseGitdirFile(basePath: string, content: string): string | null {
  const payload = parseGitdirMarkerPayload(content)
  return payload === null ? null : resolveGitMetadataPath(basePath, payload)
}

function hasValidGitDirectorySync(gitDir: string): boolean {
  return hasValidCommonGitDirectorySync(gitDir) || hasValidLinkedWorktreeGitDirectorySync(gitDir)
}

function hasValidCommonGitDirectorySync(gitDir: string): boolean {
  try {
    return (
      statSync(join(gitDir, 'HEAD')).isFile() &&
      statSync(join(gitDir, 'objects')).isDirectory() &&
      statSync(join(gitDir, 'refs')).isDirectory()
    )
  } catch {
    return false
  }
}

function hasValidLinkedWorktreeGitDirectorySync(gitDir: string): boolean {
  try {
    if (!statSync(join(gitDir, 'HEAD')).isFile() || !statSync(join(gitDir, 'commondir')).isFile()) {
      return false
    }
    const commonDir = resolveGitMetadataPath(
      gitDir,
      readFileSync(join(gitDir, 'commondir'), 'utf8')
    )
    return commonDir !== null && hasValidCommonGitDirectorySync(commonDir)
  } catch {
    return false
  }
}

function hasValidBareRepoMarkerSync(path: string): boolean {
  return hasValidCommonGitDirectorySync(path) && !gitConfigDeclaresNonBare(path)
}

function gitConfigDeclaresNonBare(gitDir: string): boolean {
  try {
    return gitConfigTextDeclaresNonBare(readFileSync(join(gitDir, 'config'), 'utf8'))
  } catch {
    return false
  }
}

function gitConfigTextDeclaresNonBare(config: string): boolean {
  const sectionHeader = /^[ \t\r]*\[([a-z\d.-]*(?:[ \t\r]+"(?:[^"\\\n]|\\[^\n])*")?)\]/i
  let inCoreSection = false
  let declaresNonBare = false
  for (const line of splitGitConfigLogicalLines(config.replace(/^\uFEFF/, ''))) {
    let rest = line
    for (let section = rest.match(sectionHeader); section; section = rest.match(sectionHeader)) {
      inCoreSection = section[1].toLowerCase() === 'core'
      rest = rest.slice(section[0].length)
    }
    if (!inCoreSection) {
      continue
    }
    const bare = rest.match(/^[ \t\r]*bare[ \t]*=(.*)$/is)
    if (bare) {
      declaresNonBare = isGitBooleanFalse(normalizeGitConfigValue(bare[1]))
    } else if (/^[ \t\r]*bare[ \t]*$/i.test(rest)) {
      // Valueless `bare` in Git config means `true`.
      declaresNonBare = false
    }
  }
  return declaresNonBare
}

function splitGitConfigLogicalLines(config: string): string[] {
  const logicalLines: string[] = []
  let current = ''
  let quoted = false
  for (const rawLine of config.split(/\r?\n/)) {
    let escaped = false
    for (let i = 0; i < rawLine.length; i++) {
      const char = rawLine[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === '"') {
        quoted = !quoted
      } else if (!quoted && (char === '#' || char === ';')) {
        break
      }
    }
    if (escaped) {
      // Value parsing needs the escape to distinguish internal and trailing whitespace.
      current += `${rawLine}\n`
    } else {
      logicalLines.push(current + rawLine)
      current = ''
      quoted = false
    }
  }
  if (current.length > 0) {
    logicalLines.push(current)
  }
  return logicalLines
}

const gitConfigValueEscapes: Partial<Record<string, string>> = {
  '\\': '\\',
  '"': '"',
  '\n': '',
  n: '\n',
  t: '\t',
  b: '\b'
}

function normalizeGitConfigValue(rawValue: string): string | null {
  let value = ''
  let quoted = false
  let trailingWhitespaceStart = 0
  for (let i = 0; i < rawValue.length; i++) {
    const char = rawValue[i]
    if (!quoted && (char === '#' || char === ';')) {
      break
    }
    if (!quoted && /[ \t\r]/.test(char)) {
      if (value.length > 0) {
        trailingWhitespaceStart ||= value.length
        value += char
      }
      continue
    }
    trailingWhitespaceStart = 0
    if (char === '\\') {
      const escaped = gitConfigValueEscapes[rawValue[++i]]
      if (escaped === undefined) {
        return null
      }
      value += escaped
    } else if (char === '"') {
      quoted = !quoted
    } else {
      value += char
    }
  }
  if (quoted) {
    return null
  }
  if (trailingWhitespaceStart > 0) {
    return value.slice(0, trailingWhitespaceStart)
  }
  return value
}

function isGitBooleanFalse(value: string | null): boolean {
  if (value === null) {
    return false
  }
  // Git converts the parsed value as a NUL-terminated string.
  const booleanValue = value.split('\0', 1)[0]
  return (
    ['', 'false', 'no', 'off'].includes(booleanValue.toLowerCase()) ||
    /^[ \t\r\n\v\f]*[+-]?(?:0x)?0+[kmg]?$/i.test(booleanValue)
  )
}
