import fs from 'node:fs/promises'
import path from 'node:path'
import { isCanonicalPathContained } from '../runtime/workspaces/task-folder/task-folder-symlink'
import { isWslBackedPath } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  driveLetterToLookUp,
  freshDriveKind,
  knownDriveLocality
} from '../wsl/filesystem/wsl-drive-project-drive-locality'
import { agentsMdEligibility } from '../../shared/bots/bot-project-agents-md'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { BotSessionStore } from './bot-project-session-context'

export function canDiscoverAgentsMd(
  project: Project,
  localRepos: Repo[],
  store: BotSessionStore
): boolean {
  const [repo] = localRepos
  if (!repo || localRepos.length !== 1 || !store.getProjectHostSetups) {
    return false
  }
  const eligible = agentsMdEligibility(
    project.id,
    store.getProjects?.() ?? [],
    store.getRepos(),
    store.getProjectHostSetups(),
    store.getSettings?.()?.agentWorkspaceTrustEnabled
  )
  return (
    typeof eligible !== 'string' &&
    eligible.id === repo.id &&
    eligible.path === repo.path &&
    eligible.addedAt === repo.addedAt &&
    path.isAbsolute(repo.path) &&
    !isWslBackedPath(repo.path)
  )
}

// A cached non-WSL answer can predate a remap. Check before even resolving the root.
export async function localDiscoveryRoot(root: string): Promise<boolean> {
  if (process.platform !== 'win32') {
    return !isWslBackedPath(root)
  }
  if (knownDriveLocality(root) === 'windows') {
    return true
  }
  const letter = driveLetterToLookUp(root)
  return letter !== null && (await freshDriveKind(letter))?.share === null
}

const MAX_PROJECT_INSTRUCTIONS_BYTES = 32_768

export async function readBoundedProjectInstructions(
  primaryRootPath: string,
  instructionsPath: string,
  discovered: boolean
): Promise<string | null> {
  const trimmed = instructionsPath.trim()
  if (
    !trimmed ||
    path.isAbsolute(trimmed) ||
    (discovered && !(await localDiscoveryRoot(primaryRootPath)))
  ) {
    return null
  }
  const canonicalRoot = await fs.realpath(primaryRootPath).catch(() => null)
  if (!canonicalRoot || (discovered && !(await localDiscoveryRoot(canonicalRoot)))) {
    return null
  }
  const candidatePath = path.resolve(canonicalRoot, trimmed)
  const stat = await fs.lstat(candidatePath, { bigint: true }).catch(() => null)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return null
  }
  const canonicalCandidate = await fs.realpath(candidatePath).catch(() => null)
  if (!canonicalCandidate || !isCanonicalPathContained(canonicalCandidate, canonicalRoot)) {
    return null
  }
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
  const fh = await fs.open(canonicalCandidate, flags).catch(() => null)
  if (!fh) {
    return null
  }
  try {
    const opened = await fh.stat({ bigint: true })
    if (
      !opened.isFile() ||
      opened.ino === 0n ||
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino
    ) {
      return null
    }
    const buffer = Buffer.allocUnsafe(MAX_PROJECT_INSTRUCTIONS_BYTES)
    const { bytesRead } = await fh.read(buffer, 0, MAX_PROJECT_INSTRUCTIONS_BYTES, 0)
    const text = buffer.subarray(0, bytesRead).toString('utf8').trim()
    return text.length > 0 ? text : null
  } catch {
    return null
  } finally {
    await fh.close().catch(() => undefined)
  }
}
