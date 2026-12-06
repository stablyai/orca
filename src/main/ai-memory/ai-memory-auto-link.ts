import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { AiMemoryRemoteProject } from '../../shared/ai-memory/ai-memory-types'

function normalizePathForCompare(targetPath: string): string {
  return path
    .resolve(targetPath)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
}

export function getFolderBasename(repoPath: string): string {
  const trimmed = repoPath.trim().replace(/[\\/]+$/, '')
  if (!trimmed) {
    return ''
  }
  const parts = trimmed.split(/[\\/]/)
  return parts.at(-1) ?? ''
}

export function normalizeMemorySlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function parseGitRemoteIdentitySlug(gitConfigText: string): string | null {
  const remoteRegex = /\[remote "(upstream|origin)"\]([\s\S]*?)(?=\n\[|$)/g
  let originSlug: string | null = null
  for (const match of gitConfigText.matchAll(remoteRegex)) {
    const remoteName = match[1]
    const section = match[2] ?? ''
    const urlMatch = section.match(/^\s*url\s*=\s*(.+)$/m)
    const rawUrl = urlMatch?.[1]?.trim()
    if (!rawUrl) {
      continue
    }
    const cleaned = rawUrl.replace(/\.git$/i, '').replace(/\/+$/, '')
    const sshMatch = cleaned.match(/^[^@]+@[^:]+:(.+)$/)
    const httpMatch = cleaned.match(/^https?:\/\/[^/]+\/(.+)$/i)
    const repoRel = sshMatch?.[1] ?? httpMatch?.[1]
    if (!repoRel) {
      continue
    }
    const slug = normalizeMemorySlug(repoRel.replace(/\//g, '-'))
    if (remoteName === 'upstream') {
      return slug
    }
    originSlug = slug
  }
  return originSlug
}

async function readGitRemoteSlug(repoPath: string): Promise<string | null> {
  try {
    const gitConfig = await readFile(path.join(repoPath, '.git', 'config'), 'utf8')
    return parseGitRemoteIdentitySlug(gitConfig)
  } catch {
    return null
  }
}

function pickBestCandidate(
  candidates: AiMemoryRemoteProject[],
  defaultWorkspace: string
): AiMemoryRemoteProject | null {
  if (candidates.length === 0) {
    return null
  }
  const sorted = [...candidates].sort((a, b) => {
    const aDefault = a.workspace === defaultWorkspace ? 1 : 0
    const bDefault = b.workspace === defaultWorkspace ? 1 : 0
    if (aDefault !== bDefault) {
      return bDefault - aDefault
    }
    return (b.pageCount ?? 0) - (a.pageCount ?? 0)
  })
  return sorted[0] ?? null
}

/**
 * Matches a local or remote checkout directory to an AI Memory project using the folder name
 * on disk (matching ai-memory's native scope resolution), never the Orca display name.
 */
export async function resolveAutoMatchedProject(
  repoPath: string,
  projects: readonly AiMemoryRemoteProject[],
  defaultWorkspace: string
): Promise<AiMemoryRemoteProject | null> {
  if (projects.length === 0 || !repoPath.trim()) {
    return null
  }

  // 1. Exact repo_path match reported by the memory provider.
  const normalizedRepoPath = normalizePathForCompare(repoPath)
  const pathMatches = projects.filter(
    (proj) => proj.repoPath && normalizePathForCompare(proj.repoPath) === normalizedRepoPath
  )
  const byPath = pickBestCandidate(pathMatches, defaultWorkspace)
  if (byPath) {
    return byPath
  }

  // 2. Git remote identity match (ai-memory's native "<org>-<repo>" resolution from upstream/origin).
  const remoteSlug = await readGitRemoteSlug(repoPath)
  if (remoteSlug) {
    const remoteMatches = projects.filter(
      (proj) => normalizeMemorySlug(proj.project) === remoteSlug
    )
    const byRemote = pickBestCandidate(remoteMatches, defaultWorkspace)
    if (byRemote) {
      return byRemote
    }
  }

  // 3. Exact folder basename match (ai-memory's native fallback: basename(cwd)).
  const folderName = getFolderBasename(repoPath)
  const folderSlug = normalizeMemorySlug(folderName)
  if (!folderSlug) {
    return null
  }

  const exactFolderMatches = projects.filter(
    (proj) =>
      proj.project.toLowerCase() === folderName.toLowerCase() ||
      normalizeMemorySlug(proj.project) === folderSlug
  )
  const byExactFolder = pickBestCandidate(exactFolderMatches, defaultWorkspace)
  if (byExactFolder) {
    return byExactFolder
  }

  // 4. Unambiguous "<org>-<folder>" suffix match (only if a single project matches).
  const suffix = `-${folderSlug}`
  const suffixMatches = projects.filter((proj) =>
    normalizeMemorySlug(proj.project).endsWith(suffix)
  )
  const uniqueProjectNames = new Set(suffixMatches.map((proj) => proj.project.toLowerCase()))
  if (uniqueProjectNames.size === 1) {
    return pickBestCandidate(suffixMatches, defaultWorkspace)
  }

  return null
}
