import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { normalizeRuntimePathSeparators } from '../../../../shared/file-access/cross-platform-path'
import { resolveGitMetadataPath } from '../../../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import type { GitMarkerScanResult } from './repo-git-marker-scan'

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

function parseGitdirFile(basePath: string, content: string): string | null {
  const payload = parseGitdirMarkerPayload(content)
  return payload === null ? null : resolveGitMetadataPath(basePath, payload)
}

function stripInlineGitComment(value: string): string {
  let inQuotes = false
  let escaped = false
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\' && inQuotes) {
      escaped = true
      continue
    }
    if (char === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && (char === '#' || char === ';')) {
      return value.slice(0, i)
    }
  }
  return value
}

function normalizeGitConfigValue(raw: string): string {
  const withoutComment = stripInlineGitComment(raw).trim()
  if (
    withoutComment.startsWith('"') &&
    withoutComment.endsWith('"') &&
    withoutComment.length >= 2
  ) {
    return withoutComment.slice(1, -1).trim()
  }
  return withoutComment
}

function isGitBooleanFalse(value: string): boolean {
  return ['', 'false', 'no', 'off', '0'].includes(value.toLowerCase())
}

async function resolveRealPathAsync(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

export async function scanGitMarkerAsync(path: string): Promise<GitMarkerScanResult> {
  const realPath = await resolveRealPathAsync(path)
  if (realPath && realPath !== path) {
    const lexicalScan = await scanGitMarkerAncestorsAsync(path)
    const realPathScan = await scanGitMarkerAncestorsAsync(realPath)
    if (
      lexicalScan.status === 'valid' &&
      realPathScan.status === 'valid' &&
      (await pathsReferToSameEntryAsync(lexicalScan.rootPath, realPathScan.rootPath))
    ) {
      return lexicalScan
    }
    return realPathScan
  }
  return scanGitMarkerAncestorsAsync(path)
}

async function scanGitMarkerAncestorsAsync(path: string): Promise<GitMarkerScanResult> {
  for (const candidate of ancestorDirectories(path)) {
    if (!(await isInsideDotGitMarkerAsync(candidate, path))) {
      const worktreeMarker = await scanWorktreeMarkerAsync(candidate)
      if (worktreeMarker.status !== 'absent') {
        return worktreeMarker
      }
    }
    if (await hasValidBareRepoMarkerAsync(candidate)) {
      return { status: 'valid', rootPath: candidate }
    }
  }
  return { status: 'absent' }
}

async function isInsideDotGitMarkerAsync(rootPath: string, targetPath: string): Promise<boolean> {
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
  return pathsReferToSameEntryAsync(join(rootPath, firstSegment), join(rootPath, '.git'))
}

async function pathsReferToSameEntryAsync(leftPath: string, rightPath: string): Promise<boolean> {
  try {
    const [leftStat, rightStat] = await Promise.all([stat(leftPath), stat(rightPath)])
    if (leftStat.ino !== 0 && leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino) {
      return true
    }
    const [leftReal, rightReal] = await Promise.all([realpath(leftPath), realpath(rightPath)])
    const leftRealPath = normalizeRuntimePathSeparators(leftReal)
    const rightRealPath = normalizeRuntimePathSeparators(rightReal)
    return process.platform === 'win32'
      ? leftRealPath.toLowerCase() === rightRealPath.toLowerCase()
      : leftRealPath === rightRealPath
  } catch {
    return false
  }
}

async function scanWorktreeMarkerAsync(worktreePath: string): Promise<GitMarkerScanResult> {
  const dotGit = join(worktreePath, '.git')
  let marker
  try {
    marker = await stat(dotGit)
  } catch {
    return { status: 'absent' }
  }

  if (marker.isDirectory()) {
    return (await hasValidGitDirectoryAsync(dotGit))
      ? { status: 'valid', rootPath: worktreePath }
      : { status: 'invalid' }
  }
  if (marker.isFile()) {
    let gitDir: string | null
    try {
      gitDir = parseGitdirFile(worktreePath, await readFile(dotGit, 'utf8'))
    } catch {
      return { status: 'invalid' }
    }
    return gitDir !== null && (await hasValidGitDirectoryAsync(gitDir))
      ? { status: 'valid', rootPath: worktreePath }
      : { status: 'invalid' }
  }
  return { status: 'invalid' }
}

async function hasValidGitDirectoryAsync(gitDir: string): Promise<boolean> {
  return (
    (await hasValidCommonGitDirectoryAsync(gitDir)) ||
    (await hasValidLinkedWorktreeGitDirectoryAsync(gitDir))
  )
}

async function hasValidCommonGitDirectoryAsync(gitDir: string): Promise<boolean> {
  try {
    const [head, objects, refs] = await Promise.all([
      stat(join(gitDir, 'HEAD')),
      stat(join(gitDir, 'objects')),
      stat(join(gitDir, 'refs'))
    ])
    return head.isFile() && objects.isDirectory() && refs.isDirectory()
  } catch {
    return false
  }
}

async function hasValidLinkedWorktreeGitDirectoryAsync(gitDir: string): Promise<boolean> {
  try {
    const [head, commonDirStat] = await Promise.all([
      stat(join(gitDir, 'HEAD')),
      stat(join(gitDir, 'commondir'))
    ])
    if (!head.isFile() || !commonDirStat.isFile()) {
      return false
    }
    const commonDir = resolveGitMetadataPath(
      gitDir,
      await readFile(join(gitDir, 'commondir'), 'utf8')
    )
    return commonDir !== null && (await hasValidCommonGitDirectoryAsync(commonDir))
  } catch {
    return false
  }
}

async function hasValidBareRepoMarkerAsync(path: string): Promise<boolean> {
  return (
    (await hasValidCommonGitDirectoryAsync(path)) && !(await gitConfigDeclaresNonBareAsync(path))
  )
}

async function gitConfigDeclaresNonBareAsync(gitDir: string): Promise<boolean> {
  try {
    const config = await readFile(join(gitDir, 'config'), 'utf8')
    let inCoreSection = false
    for (const line of config.split(/\r?\n/)) {
      const section = line.match(/^\s*\[([^\]]+)\]/)
      if (section) {
        inCoreSection = section[1].trim().toLowerCase() === 'core'
        continue
      }
      const bare = line.match(/^\s*bare\s*=\s*(.*?)\s*$/i)
      if (inCoreSection && bare) {
        return isGitBooleanFalse(normalizeGitConfigValue(bare[1]))
      }
    }
    return false
  } catch {
    return false
  }
}
