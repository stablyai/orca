// Identification and stray-root-file safety checks for multi-repo folder project task workspaces.
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { isFileMissing } from '#shared/errors/errno-code'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId, getRepoMainWorktreeId } from '#shared/worktree/id'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import type { Worktree } from '#shared/worktree/types'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  confirmedStoppedDistro,
  distroKeptStopped
} from '../../../git/worktrees/catalog/worktree-stopped-distro'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  isCanonicalPathContained,
  readPendingManifestState
} from '../../../runtime/workspaces/task-folder/task-folder-symlink'
import { readFolderWorkspaceListing } from '../../catalog/folder-workspace-listing'
import { getRepoOwnedWorktreeMeta } from '../../catalog/worktree-metadata-ownership'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

const MAX_ROOT_WALK_ENTRIES = 4096
const EXTRA_ROOT_SAMPLE_LIMIT = 16
const RUNNER_DIR_PREFIX = 'setup-runner-'
const RUNNER_GITIGNORE = `${RUNNER_DIR_PREFIX}*\n.gitignore\n`
const UUID_PATTERN = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const RUNNER_FILE_PATTERN = new RegExp(
  `^${UUID_PATTERN}\\.(sh|cmd)(\\.${UUID_PATTERN}\\.done(\\.tmp)?)?$`
)

function hasGitTaskFolderMembers(
  members: readonly TaskFolderMemberCheckout[] | undefined
): boolean {
  return members !== undefined && members.some((member) => member.kind === 'git')
}

export function isCleanableFolderTaskWorkspace(
  repo: Pick<Repo, 'kind' | 'path'>,
  worktree: Pick<Worktree, 'isMainWorktree' | 'taskFolderRoot' | 'taskFolderMembers'>
): boolean {
  if (!isFolderRepo(repo) || worktree.isMainWorktree) {
    return false
  }
  const root = worktree.taskFolderRoot?.trim()
  return (
    Boolean(root) &&
    !areWorktreePathsEqual(root!, repo.path) &&
    hasGitTaskFolderMembers(worktree.taskFolderMembers)
  )
}

/** Whether a folder project owns (or can materialize) multi-repo Git task workspaces. */
export function isCleanableFolderProject(
  store: Pick<
    RuntimeStore,
    | 'getAllWorktreeMeta'
    | 'getAllWorktreeMetaForHost'
    | 'getProjects'
    | 'getProjectHostSetups'
    | 'getRepos'
  >,
  repo: Repo,
  repoOwnerCount?: number
): boolean {
  if (!isFolderRepo(repo)) {
    return false
  }
  const owners = repoOwnerCount ?? store.getRepos().filter((row) => row.id === repo.id).length
  const rootId = getRepoMainWorktreeId(repo)
  const { ids, metadata } = readFolderWorkspaceListing(store, repo, owners)
  for (const worktreeId of ids) {
    if (worktreeId === rootId) {
      continue
    }
    const meta = getRepoOwnedWorktreeMeta(repo, worktreeId, metadata, owners)
    if (
      meta &&
      isCleanableFolderTaskWorkspace(repo, {
        isMainWorktree: false,
        taskFolderRoot: meta.taskFolderRoot,
        taskFolderMembers: meta.taskFolderMembers
      })
    ) {
      return true
    }
  }
  const hostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === hostId))
  if (!setup) {
    return false
  }
  const project = store.getProjects().find((entry) => entry.id === setup.projectId)
  return Boolean(project?.members?.some((member) => member.kind === 'git'))
}

/** Worktree IDs for member Git repos inside a task folder (for orchestration/bot hold checks). */
export function listFolderTaskMemberWorktreeIds(
  members: readonly TaskFolderMemberCheckout[] | undefined
): string[] {
  if (!members?.length) {
    return []
  }
  const ids: string[] = []
  for (const member of members) {
    if (member.kind === 'git' && member.repoId) {
      ids.push(composeWorktreeId(member.repoId, member.checkoutPath))
    }
  }
  return ids
}

/** All filesystem roots owned by a folder task workspace (its root plus member checkouts). */
export function listFolderTaskCleanupPaths(
  taskFolderRoot: string | undefined,
  members: readonly TaskFolderMemberCheckout[] | undefined
): string[] {
  const paths: string[] = []
  if (taskFolderRoot) {
    paths.push(taskFolderRoot)
  }
  for (const member of members ?? []) {
    if (member.kind === 'git' && member.checkoutPath) {
      paths.push(member.checkoutPath)
    }
  }
  return paths
}

type FolderTaskRootExtraFilesResult =
  | { kind: 'clean' }
  | { kind: 'extra-files'; extraRootFiles: WorktreeAtRiskLocalFiles }
  | { kind: 'wsl-stopped'; distro?: string }
  | { kind: 'unreadable' }

type ExpectedRole = 'git-member' | 'folder-member' | 'linked-entry' | 'container'

type ExpectedRootEntry = {
  segments: string[]
  role: ExpectedRole
}

type ExpectedRootIndex = {
  exact: Map<string, ExpectedRole>
  byLower: Map<string, ExpectedRootEntry[]>
}

function validRelativeSegments(relativePath: string): string[] | null {
  if (!relativePath || (process.platform === 'win32' && /[\\:]/.test(relativePath))) {
    return null
  }
  const segments = relativePath.split('/')
  if (segments.some((part) => !part || part === '.' || part === '..')) {
    return null
  }
  return segments
}

function registerExpectedEntry(
  index: ExpectedRootIndex,
  segments: string[],
  role: ExpectedRole,
  overwrite: boolean
): void {
  const rel = segments.join('/')
  if (!overwrite && index.exact.has(rel)) {
    return
  }
  index.exact.set(rel, role)
  const lower = rel.toLowerCase()
  const existing = index.byLower.get(lower) ?? []
  const filtered = existing.filter((entry) => entry.segments.join('/') !== rel)
  filtered.push({ segments, role })
  index.byLower.set(lower, filtered)
}

function addContainerAncestors(index: ExpectedRootIndex, segments: readonly string[]): void {
  for (let i = 1; i < segments.length; i += 1) {
    registerExpectedEntry(index, segments.slice(0, i), 'container', false)
  }
}

function matchesFsIdentity(args: {
  left: BigIntStats
  right: BigIntStats
  resolvedRoot: string
  expectedLeafName: string
  siblingEntryNames: ReadonlySet<string>
}): boolean {
  if (
    args.left.ino !== 0n &&
    args.right.ino !== 0n &&
    args.left.dev === args.right.dev &&
    args.left.ino === args.right.ino
  ) {
    return true
  }
  // Windows FAT/SMB volumes may report zero inodes; allow alternate casing only when no exact sibling exists.
  return (
    process.platform === 'win32' &&
    !args.resolvedRoot.toLowerCase().startsWith('\\\\wsl') &&
    (args.left.ino === 0n || args.right.ino === 0n) &&
    !args.siblingEntryNames.has(args.expectedLeafName)
  )
}

async function inspectOrcaDir(
  orcaDir: string,
  stray: string[],
  signal: AbortSignal | undefined
): Promise<'ok' | 'unreadable'> {
  const stat = await lstat(orcaDir).catch(() => null)
  if (!stat) {
    return 'unreadable'
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    stray.push('.orca')
    return 'ok'
  }
  const entries = await readdir(orcaDir, { withFileTypes: true }).catch(() => null)
  if (!entries) {
    return 'unreadable'
  }
  for (const entry of entries) {
    throwIfWorkspaceCleanupScanAborted(signal)
    const childPath = path.join(orcaDir, entry.name)
    const childRel = `.orca/${entry.name}`
    const childStat = await lstat(childPath).catch(() => null)
    if (!childStat) {
      return 'unreadable'
    }
    if (entry.name === '.gitignore') {
      if (childStat.isSymbolicLink() || !childStat.isFile()) {
        stray.push(childRel)
        continue
      }
      const text = await readFile(childPath, 'utf8').catch(() => null)
      if (text !== RUNNER_GITIGNORE) {
        stray.push(childRel)
      }
      continue
    }
    if (
      !entry.name.startsWith(RUNNER_DIR_PREFIX) ||
      childStat.isSymbolicLink() ||
      !childStat.isDirectory()
    ) {
      stray.push(childStat.isDirectory() && !childStat.isSymbolicLink() ? `${childRel}/` : childRel)
      continue
    }
    const runnerFiles = await readdir(childPath, { withFileTypes: true }).catch(() => null)
    if (!runnerFiles) {
      return 'unreadable'
    }
    for (const file of runnerFiles) {
      throwIfWorkspaceCleanupScanAborted(signal)
      const filePath = path.join(childPath, file.name)
      const fileStat = await lstat(filePath).catch(() => null)
      if (!fileStat) {
        return 'unreadable'
      }
      if (fileStat.isSymbolicLink() || !fileStat.isFile() || !RUNNER_FILE_PATTERN.test(file.name)) {
        const suffix = fileStat.isDirectory() && !fileStat.isSymbolicLink() ? '/' : ''
        stray.push(`${childRel}/${file.name}${suffix}`)
      }
    }
  }
  return 'ok'
}

/**
 * Inspects a folder task workspace root asynchronously (lstat/readdir only) and fails closed if
 * any entry exists outside `taskFolderMembers`, valid manifest `linkedRootEntries`, or Orca's
 * own manifest and setup-runner files.
 */
export async function inspectFolderTaskRootExtraFiles(args: {
  taskFolderRoot: string
  members: readonly TaskFolderMemberCheckout[]
  signal?: AbortSignal
}): Promise<FolderTaskRootExtraFilesResult> {
  const { taskFolderRoot, members, signal } = args
  if (await distroKeptStopped(taskFolderRoot)) {
    return { kind: 'wsl-stopped', distro: await confirmedStoppedDistro(taskFolderRoot) }
  }
  try {
    return await withWorkspaceCleanupTimeout(
      (timeoutSignal) => walkTaskFolderRoot(taskFolderRoot, members, timeoutSignal),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking workspace root files.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return { kind: 'unreadable' }
  }
}

async function readTaskFolderManifest(
  resolvedRoot: string
): Promise<
  | { kind: 'ok'; manifestStat: BigIntStats | null; linkedRootEntries: string[] }
  | { kind: 'unreadable' }
> {
  const manifestPath = path.join(resolvedRoot, '.orca-task-folder.json')
  const manifestStat = await lstat(manifestPath, { bigint: true }).catch((error: unknown) =>
    isFileMissing(error) ? 'missing' : null
  )
  if (manifestStat === null) {
    return { kind: 'unreadable' }
  }
  if (manifestStat === 'missing') {
    return { kind: 'ok', manifestStat: null, linkedRootEntries: [] }
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return { kind: 'unreadable' }
  }
  const manifestState = await readPendingManifestState(manifestPath)
  if (!manifestState) {
    return { kind: 'unreadable' }
  }
  return { kind: 'ok', manifestStat, linkedRootEntries: manifestState.linkedRootEntries }
}

function buildExpectedRootEntries(
  resolvedRoot: string,
  members: readonly TaskFolderMemberCheckout[],
  linkedRootEntries: readonly string[]
): ExpectedRootIndex | null {
  const expected: ExpectedRootIndex = { exact: new Map(), byLower: new Map() }
  for (const member of members) {
    const resolvedCheckout = path.resolve(member.checkoutPath)
    if (!isCanonicalPathContained(resolvedCheckout, resolvedRoot)) {
      continue
    }
    const segments = validRelativeSegments(member.relativePath)
    if (!segments) {
      return null
    }
    const expectedPath = path.resolve(resolvedRoot, ...segments)
    if (!areWorktreePathsEqual(expectedPath, resolvedCheckout)) {
      return null
    }
    registerExpectedEntry(
      expected,
      segments,
      member.kind === 'git' ? 'git-member' : 'folder-member',
      true
    )
    addContainerAncestors(expected, segments)
  }
  for (const linked of linkedRootEntries) {
    const segments = validRelativeSegments(linked)
    if (!segments) {
      continue
    }
    registerExpectedEntry(expected, segments, 'linked-entry', false)
    addContainerAncestors(expected, segments)
  }
  return expected
}

async function resolveExpectedRole(args: {
  resolvedRoot: string
  rel: string
  entryStat: BigIntStats
  expected: ExpectedRootIndex
  siblingEntryNames: ReadonlySet<string>
}): Promise<ExpectedRole | undefined> {
  const exactRole = args.expected.exact.get(args.rel)
  if (exactRole) {
    return exactRole
  }
  const candidates = args.expected.byLower.get(args.rel.toLowerCase())
  if (!candidates) {
    return undefined
  }
  for (const candidate of candidates) {
    const candidatePath = path.join(args.resolvedRoot, ...candidate.segments)
    const candidateStat = await lstat(candidatePath, { bigint: true }).catch(() => null)
    if (
      candidateStat &&
      matchesFsIdentity({
        left: args.entryStat,
        right: candidateStat,
        resolvedRoot: args.resolvedRoot,
        expectedLeafName: candidate.segments.at(-1)!,
        siblingEntryNames: args.siblingEntryNames
      })
    ) {
      return candidate.role
    }
  }
  return undefined
}

async function handleRootMetadataEntry(args: {
  resolvedRoot: string
  entryName: string
  fullPath: string
  entryStat: BigIntStats
  manifestStat: BigIntStats | null
  siblingEntryNames: ReadonlySet<string>
  stray: string[]
  signal: AbortSignal | undefined
}): Promise<'handled' | 'not-metadata' | 'unreadable'> {
  const { resolvedRoot, entryName, fullPath, entryStat, manifestStat, siblingEntryNames } = args
  if (manifestStat !== null && entryName.toLowerCase() === '.orca-task-folder.json') {
    const sameManifest =
      entryName === '.orca-task-folder.json' ||
      matchesFsIdentity({
        left: entryStat,
        right: manifestStat,
        resolvedRoot,
        expectedLeafName: '.orca-task-folder.json',
        siblingEntryNames
      })
    return sameManifest ? 'handled' : 'not-metadata'
  }
  if (entryName.toLowerCase() === '.orca') {
    let isCanonicalOrca = entryName === '.orca'
    if (!isCanonicalOrca) {
      const canonicalStat = await lstat(path.join(resolvedRoot, '.orca'), { bigint: true }).catch(
        () => null
      )
      isCanonicalOrca =
        canonicalStat !== null &&
        matchesFsIdentity({
          left: entryStat,
          right: canonicalStat,
          resolvedRoot,
          expectedLeafName: '.orca',
          siblingEntryNames
        })
    }
    if (!isCanonicalOrca) {
      return 'not-metadata'
    }
    return (await inspectOrcaDir(fullPath, args.stray, args.signal)) === 'unreadable'
      ? 'unreadable'
      : 'handled'
  }
  return 'not-metadata'
}

function classifyRootEntry(args: {
  rel: string
  entryStat: BigIntStats
  role: ExpectedRole | undefined
  queue: string[]
  stray: string[]
}): void {
  const { rel, entryStat, role, queue, stray } = args
  const strayLabel = entryStat.isDirectory() && !entryStat.isSymbolicLink() ? `${rel}/` : rel
  if (role === 'git-member') {
    if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
      stray.push(rel)
    }
    return
  }
  if (role === 'folder-member') {
    if (!entryStat.isSymbolicLink()) {
      stray.push(strayLabel)
    }
    return
  }
  if (role === 'linked-entry') {
    const safeLink =
      entryStat.isSymbolicLink() ||
      (process.platform === 'win32' && entryStat.isFile() && entryStat.nlink > 1n)
    if (!safeLink) {
      stray.push(strayLabel)
    }
    return
  }
  if (role === 'container') {
    if (entryStat.isSymbolicLink() || !entryStat.isDirectory()) {
      stray.push(rel)
    } else {
      queue.push(rel)
    }
    return
  }
  stray.push(strayLabel)
}

async function walkTaskFolderRoot(
  taskFolderRoot: string,
  members: readonly TaskFolderMemberCheckout[],
  signal: AbortSignal | undefined
): Promise<FolderTaskRootExtraFilesResult> {
  throwIfWorkspaceCleanupScanAborted(signal)
  const resolvedRoot = path.resolve(taskFolderRoot)
  const rootStat = await lstat(resolvedRoot, { bigint: true }).catch(() => null)
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return { kind: 'unreadable' }
  }

  const manifest = await readTaskFolderManifest(resolvedRoot)
  if (manifest.kind === 'unreadable') {
    return { kind: 'unreadable' }
  }

  const expected = buildExpectedRootEntries(resolvedRoot, members, manifest.linkedRootEntries)
  if (!expected) {
    return { kind: 'unreadable' }
  }

  const stray: string[] = []
  let complete = true
  let visited = 0
  const queue: string[] = ['']
  while (queue.length > 0 && complete) {
    throwIfWorkspaceCleanupScanAborted(signal)
    const currentRel = queue.shift()!
    const currentDir = currentRel ? path.join(resolvedRoot, ...currentRel.split('/')) : resolvedRoot
    const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => null)
    if (!entries) {
      return { kind: 'unreadable' }
    }
    const siblingEntryNames = new Set(entries.map((entry) => entry.name))
    for (const entry of entries) {
      throwIfWorkspaceCleanupScanAborted(signal)
      visited += 1
      if (visited > MAX_ROOT_WALK_ENTRIES) {
        complete = false
        break
      }
      const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name
      const fullPath = path.join(currentDir, entry.name)
      const entryStat = await lstat(fullPath, { bigint: true }).catch(() => null)
      if (!entryStat) {
        return { kind: 'unreadable' }
      }
      if (currentRel === '') {
        const metaStatus = await handleRootMetadataEntry({
          resolvedRoot,
          entryName: entry.name,
          fullPath,
          entryStat,
          manifestStat: manifest.manifestStat,
          siblingEntryNames,
          stray,
          signal
        })
        if (metaStatus === 'unreadable') {
          return { kind: 'unreadable' }
        }
        if (metaStatus === 'handled') {
          continue
        }
      }
      const role = await resolveExpectedRole({
        resolvedRoot,
        rel,
        entryStat,
        expected,
        siblingEntryNames
      })
      classifyRootEntry({ rel, entryStat, role, queue, stray })
    }
  }

  if (stray.length === 0 && complete) {
    return { kind: 'clean' }
  }
  const sorted = [...new Set(stray)].sort()
  return {
    kind: 'extra-files',
    extraRootFiles: {
      count: sorted.length,
      samplePaths: sorted.slice(0, EXTRA_ROOT_SAMPLE_LIMIT),
      complete
    }
  }
}
