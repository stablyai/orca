import fs from 'node:fs/promises'
import { release } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../../shared/bot-types'
import { botHomeOfSession } from '../../../shared/bots/chats/bot-home-of'
import { agentsMdEligibility } from '../../../shared/bots/bot-project-agents-md'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isCanonicalPathContained } from '../../runtime/workspaces/task-folder/task-folder-symlink'
import { filesystemTypeIsLocalDisk } from '../../orcad/instance-lock/orcad-data-root-locality'
import { createLocalDriveAdvisory, probeLocalDrive } from '../../wsl/filesystem/drive-letter-kinds'
import {
  driveLetterToLookUp,
  knownDriveLocality
} from '../../wsl/filesystem/wsl-drive-project-drive-locality'
import type { BotSessionStore } from './bot-project-session-context'

export type HomeLaunch = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'location'
  | 'providerHandleChain'
  | 'forkedFrom'
  | 'providerSwitchedAtFence'
  | 'providerContextBoundary'
>

// Agents that rebuild their preamble on restart still resume the previous conversation.
export function newOwnerHome(
  bot: Bot,
  record: HomeLaunch,
  rootOfSession?: (id: string) => string
): boolean {
  return (
    record.providerHandleChain.length === 0 &&
    // In-place clear resets handles. Older hosts also recorded clear as a successor session.
    record.providerContextBoundary === undefined &&
    (!rootOfSession || rootOfSession(record.sessionId) === record.sessionId) &&
    !record.forkedFrom &&
    record.providerSwitchedAtFence === undefined &&
    isNativeLocalLocation(record.location) &&
    record.location.workspaceId === folderWorkspaceKey(bot.folderWorkspaceId) &&
    botHomeOfSession(bot, record.sessionId, rootOfSession) === 'owner'
  )
}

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
    path.isAbsolute(repo.path)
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

type CheckDrive = (letter: string) => Promise<boolean>

async function windowsAgentsMd(
  root: string,
  expected: string | null,
  checkDrive: CheckDrive
): Promise<string | null> {
  if (knownDriveLocality(root) !== 'windows') {
    const letter = driveLetterToLookUp(root)
    if (!letter || !(await checkDrive(letter))) {
      return null
    }
  }
  const security = await loadWindowsSecurityAsync()
  if ('error' in security || !security.addon.hasNativeExport('projectAgentsMdBoundAsync')) {
    return null
  }
  const result = await security.addon.projectAgentsMdBoundAsync(root, expected)
  if (expected === null) {
    return typeof result === 'string' && /^win1-[0-9a-f]{64}$/.test(result) ? result : null
  }
  return Buffer.isBuffer(result) && result.length <= MAX_PROJECT_INSTRUCTIONS_BYTES
    ? result.toString('utf8').trim() || null
    : null
}

async function macAgentsMd(root: string, expected: string | null): Promise<string | null> {
  const identity = /^mac1-\d+-\d+-\d+-\d+$/
  if (expected !== null && !identity.test(expected)) {
    return null
  }
  const { resolveWorktreeCowHelperPath } =
    await import('../../git/worktrees/creation/worktree-cow-clone-helper')
  const helper = await resolveWorktreeCowHelperPath()
  if (!helper) {
    return null
  }
  const result = await runProcess({
    program: helper,
    args: ['project-agents-md', root, expected ?? 'probe'],
    timeoutMs: 5000,
    maxOutputBytes: MAX_PROJECT_INSTRUCTIONS_BYTES * 2
  })
  if (result.code !== 0 || result.timedOut) {
    return null
  }
  const value = result.stdout.trim()
  if (expected === null && !identity.test(value)) {
    return null
  }
  return value || null
}

async function readText(handle: fs.FileHandle) {
  const buffer = Buffer.allocUnsafe(MAX_PROJECT_INSTRUCTIONS_BYTES)
  const { bytesRead } = await handle.read(buffer, 0, MAX_PROJECT_INSTRUCTIONS_BYTES, 0)
  return buffer.subarray(0, bytesRead).toString('utf8').trim() || null
}

// Null requests a grant identity. A read must match that identity on the very directory
// used for the relative open. Do not substitute the registered path for an unavailable ID.
async function discovery(
  root: string,
  expected: string | null,
  checkDrive: CheckDrive = probeLocalDrive
): Promise<string | null> {
  if (
    !supportsDiscovery() ||
    !path.isAbsolute(root) ||
    !/^(?:\/(?![\\/])|[A-Za-z]:[\\/])/.test(root) ||
    root.split(path.sep === '/' ? '/' : /[\\/]/).some((part) => part === '.' || part === '..')
  ) {
    return null
  }
  if (process.platform === 'win32') {
    return windowsAgentsMd(root, expected, checkDrive)
  }
  if (process.platform === 'darwin') {
    return macAgentsMd(root, expected)
  }

  // Linux procfs magic links resolve to the held directory, even if its name changes.
  const { O_RDONLY, O_DIRECTORY, O_NONBLOCK, O_NOFOLLOW } = fs.constants
  const descriptors = '/proc/self/fd'
  if (
    !O_DIRECTORY ||
    !O_NONBLOCK ||
    !O_NOFOLLOW ||
    (await fs.statfs(descriptors)).type !== 0x9fa0
  ) {
    return null
  }
  const flags = O_RDONLY | O_NONBLOCK | O_NOFOLLOW
  const directoryFlags = flags | O_DIRECTORY
  let parent = await fs.open('/', directoryFlags)
  try {
    for (const part of root.split('/').filter(Boolean)) {
      const previous = parent
      parent = await fs.open(`${descriptors}/${previous.fd}/${part}`, directoryFlags)
      await previous.close()
    }
    // Inspect the held checkout itself. Overlay and eCryptfs can hide a remote lower filesystem.
    const { type } = await fs.statfs(`${descriptors}/${parent.fd}`)
    if (
      type === 0x794c7630 ||
      type === 0xf15f ||
      !filesystemTypeIsLocalDisk('linux', type, () => null)
    ) {
      return null
    }
    const dir = await parent.stat({ bigint: true })
    if (!dir.isDirectory() || dir.dev <= 0n || dir.ino <= 0n || !(dir.birthtimeNs > 0n)) {
      return null
    }
    const identity = `linux1-${dir.dev}-${dir.ino}-${dir.birthtimeNs}`
    if (expected === null) {
      return identity
    }
    if (identity !== expected) {
      return null
    }
    const file = await fs.open(`${descriptors}/${parent.fd}/AGENTS.md`, flags)
    try {
      const child = await file.stat({ bigint: true })
      if (!child.isFile() || child.ino === 0n || child.dev !== dir.dev) {
        return null
      }
      return await readText(file)
    } finally {
      await file.close()
    }
  } finally {
    await parent.close()
  }
}

// Only Settings can reuse a drive hint. Each grant and read makes a separate fresh check.
export function createCheckoutAdvisory() {
  const driveHint = createLocalDriveAdvisory()
  const pending = new Map<string, Promise<string | null>>()
  return (root: string) => {
    const active = pending.get(root)
    if (active) {
      return active
    }
    const check = discovery(root, null, driveHint)
      .catch(() => null)
      .finally(() => pending.delete(root))
    pending.set(root, check)
    return check
  }
}

export function projectCheckoutIdentity(root: string) {
  return discovery(root, null).catch(() => null)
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
  discovered: boolean,
  checkoutId?: string
): Promise<string | null> {
  const trimmed = instructionsPath.trim()
  if (!trimmed || path.isAbsolute(trimmed) || (discovered && trimmed !== 'AGENTS.md')) {
    return null
  }
  if (discovered) {
    return checkoutId ? discovery(primaryRootPath, checkoutId).catch(() => null) : null
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const source = await openExplicitInstructions(primaryRootPath, trimmed).catch(
      (error: unknown) => {
        // A configured name may briefly disappear during a save. Restart all checks once.
        return error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ESTALE')
          ? 'retry'
          : null
      }
    )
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
      if (opened.dev !== inspected.dev || opened.ino !== inspected.ino) {
        continue
      }
      return await readText(handle)
    } catch {
      return null
    } finally {
      await handle.close().catch(() => undefined)
    }
  }
  return null
}
