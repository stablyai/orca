import fs from 'node:fs/promises'
import { release } from 'node:os'
import path from 'node:path'
import { isCanonicalPathContained } from '../runtime/workspaces/task-folder/task-folder-symlink'
import { isWslBackedPath } from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  driveLetterToLookUp,
  freshDriveKind,
  knownDriveLocality
} from '../wsl/filesystem/wsl-drive-project-drive-locality'
import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'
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
    supportsDiscovery() &&
    path.isAbsolute(repo.path) &&
    !isWslBackedPath(repo.path)
  )
}

const MAX_PROJECT_INSTRUCTIONS_BYTES = 32_768

function supportsDiscovery(): boolean {
  return (
    process.platform === 'win32' ||
    process.platform === 'linux' ||
    (process.platform === 'darwin' && Number(release().split('.')[0]) >= 21)
  )
}

async function windowsAgentsMd(root: string, probe: boolean): Promise<Buffer | null> {
  try {
    if (isWslBackedPath(root)) {
      return null
    }
    if (knownDriveLocality(root) !== 'windows') {
      const letter = driveLetterToLookUp(root)
      if (!letter || (await freshDriveKind(letter))?.share !== null) {
        return null
      }
    }
    const security = await loadWindowsSecurityAsync()
    if ('error' in security || !security.addon.hasNativeExport('projectAgentsMdAsync')) {
      return null
    }
    const bytes = await security.addon.projectAgentsMdAsync(root, probe)
    return Buffer.isBuffer(bytes) && bytes.length <= (probe ? 0 : MAX_PROJECT_INSTRUCTIONS_BYTES)
      ? bytes
      : null
  } catch {
    return null
  }
}

async function openDiscoveryPath(root: string, target: 'root' | 'AGENTS.md') {
  const { O_RDONLY, O_DIRECTORY, O_NONBLOCK, O_NOFOLLOW } = fs.constants
  if (
    !supportsDiscovery() ||
    !O_DIRECTORY ||
    !O_NONBLOCK ||
    !O_NOFOLLOW ||
    !path.isAbsolute(root) ||
    isWslBackedPath(root) ||
    root.split('/').some((part) => part === '.' || part === '..')
  ) {
    return null
  }
  const directory = target === 'root'
  const flags = O_RDONLY | O_NONBLOCK
  if (process.platform === 'darwin') {
    // XNU 8019+ <sys/fcntl.h>. O_NOFOLLOW_ANY covers every component and excludes O_NOFOLLOW.
    const O_NOFOLLOW_ANY = 0x20000000
    return fs.open(
      directory ? root : path.join(root, 'AGENTS.md'),
      flags | O_NOFOLLOW_ANY | (directory ? O_DIRECTORY : 0)
    )
  }

  // Linux procfs magic links resolve to the held directory, even if its name changes.
  const descriptors = '/proc/self/fd'
  if (process.platform !== 'linux' || (await fs.statfs(descriptors)).type !== 0x9fa0) {
    return null
  }
  const directoryFlags = flags | O_DIRECTORY | O_NOFOLLOW
  let parent = await fs.open('/', directoryFlags)
  let returnedRoot = false
  try {
    for (const part of root.split('/').filter(Boolean)) {
      const previous = parent
      parent = await fs.open(`${descriptors}/${previous.fd}/${part}`, directoryFlags)
      await previous.close()
    }
    if (directory) {
      returnedRoot = true
      return parent
    }
    return await fs.open(`${descriptors}/${parent.fd}/AGENTS.md`, flags | O_NOFOLLOW)
  } finally {
    if (!returnedRoot) {
      await parent.close().catch(() => undefined)
    }
  }
}

export async function localDiscoveryRoot(root: string): Promise<boolean> {
  if (process.platform === 'win32') {
    return (await windowsAgentsMd(root, true)) !== null
  }
  const handle = await openDiscoveryPath(root, 'root').catch(() => null)
  if (!handle) {
    return false
  }
  await handle.close()
  return true
}

async function openExplicitInstructions(root: string, trimmed: string) {
  const canonicalRoot = await fs.realpath(root)
  const candidate = path.resolve(canonicalRoot, trimmed)
  const inspected = await fs.lstat(candidate, { bigint: true })
  if (!inspected.isFile()) {
    return null
  }
  const canonical = await fs.realpath(candidate)
  if (!isCanonicalPathContained(canonical, canonicalRoot)) {
    return null
  }
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const handle = await fs.open(canonical, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0))
  return { handle, inspected }
}

export async function readBoundedProjectInstructions(
  primaryRootPath: string,
  instructionsPath: string,
  discovered: boolean
): Promise<string | null> {
  const trimmed = instructionsPath.trim()
  if (!trimmed || path.isAbsolute(trimmed) || (discovered && trimmed !== 'AGENTS.md')) {
    return null
  }
  if (discovered && process.platform === 'win32') {
    return (await windowsAgentsMd(primaryRootPath, false))?.toString('utf8').trim() || null
  }
  for (let attempt = 0; attempt < (discovered ? 1 : 2); attempt++) {
    const source = discovered
      ? {
          handle: await openDiscoveryPath(primaryRootPath, 'AGENTS.md').catch(() => null),
          inspected: null
        }
      : await openExplicitInstructions(primaryRootPath, trimmed).catch((error: unknown) => {
          // A configured name may briefly disappear during a save. Restart all checks once.
          return error instanceof Error &&
            'code' in error &&
            (error.code === 'ENOENT' || error.code === 'ESTALE')
            ? 'retry'
            : null
        })
    if (source === 'retry') {
      continue
    }
    if (!source?.handle) {
      return null
    }
    const { handle, inspected } = source
    try {
      const opened = await handle.stat({ bigint: true })
      if (!opened.isFile() || opened.ino === 0n) {
        return null
      }
      // Editors can replace a configured file on save. Revalidate once, never read a mismatched handle.
      if (inspected && (opened.dev !== inspected.dev || opened.ino !== inspected.ino)) {
        continue
      }
      const buffer = Buffer.allocUnsafe(MAX_PROJECT_INSTRUCTIONS_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, MAX_PROJECT_INSTRUCTIONS_BYTES, 0)
      return buffer.subarray(0, bytesRead).toString('utf8').trim() || null
    } catch {
      return null
    } finally {
      await handle.close().catch(() => undefined)
    }
  }
  return null
}
