// Rename worktrees aside to a unique same-volume sibling before recursive deletion, and sweep crash leftovers.

import { readdir, readdirWithFileTypes, rmdir } from '../../filesystem/asar-transparent-fs'
import { join } from 'node:path'
import { removeHostTree, toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../ipc/worktrees/paths/worktree-logic'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { isRepoOnCatalogHost } from '../../../shared/execution-host/execution-host'
import { getPathOps } from './worktree-removal-home-guard'
import { WORKTREE_TRASH_SIBLING_PATTERN } from './worktree-trash-rename'
import {
  applyPinnedIdentities,
  createPinnedDirectoryIdentities,
  normalizeSweepPath,
  readVerifiedDirectoryStep,
  recordPinnedIdentity,
  resolvePinnedDirectoryStates,
  verifyDirectoryChain,
  type PinnedDirectoryIdentities,
  type VerifiedDirectoryStep,
  type WorktreeTrashSweepRoot,
  type WorktreeTrashSweepRootInput
} from './worktree-trash-directory-chain'

export {
  createWorktreeTrashSiblingPath,
  isWorktreeTrashPath,
  removeWorktreeTrashPath,
  renameDirectoryToWorktreeTrash,
  WORKTREE_TRASH_SIBLING_PREFIX,
  type WorktreeTrashRenameVerification
} from './worktree-trash-rename'
export type {
  VerifiedDirectoryStep,
  WorktreeTrashSweepRoot,
  WorktreeTrashSweepRootInput
} from './worktree-trash-directory-chain'

export const WORKTREE_TRASH_DIR_NAME = '.orca-worktree-trash'

// Only names produced by the retired rename scheme qualify for legacy cleanup.
const TRASH_ENTRY_PATTERN = /^wt-\d+-[0-9a-f]{8}$/
const LEGACY_TRASH_SWEEP_MAX_CONTAINERS = 200

export type SweepWorktreeTrashOptions = {
  signal?: AbortSignal
}

type LegacyTrashCandidate = {
  trashRoot: string
  chain: readonly VerifiedDirectoryStep[]
}

/** Delete legacy `.orca-worktree-trash/wt-*` entries from older releases; during startup, sibling `.orca-trash-*` folders are deleted only by recovery when durably recorded. */
export async function sweepStaleWorktreeTrash(
  workspaceRoots: readonly WorktreeTrashSweepRootInput[],
  options: SweepWorktreeTrashOptions = {}
): Promise<{ removed: number }> {
  let removed = 0
  const { signal } = options
  const { candidates: legacyTrashCandidates, pinnedIdentities } = await collectLegacyTrashRoots(
    workspaceRoots,
    signal
  )
  for (const candidate of legacyTrashCandidates) {
    if (signal?.aborted) {
      break
    }
    const verifiedTrashChain = await verifyDirectoryChain(candidate.chain, pinnedIdentities)
    if (!verifiedTrashChain || signal?.aborted) {
      continue
    }
    let entries: string[]
    try {
      entries = await readdir(toHostRemovalPath(candidate.trashRoot))
    } catch {
      continue
    }
    let removedFromCandidate = 0
    for (const entry of entries) {
      if (signal?.aborted) {
        break
      }
      if (!TRASH_ENTRY_PATTERN.test(entry)) {
        continue
      }
      const entryPath = join(candidate.trashRoot, entry)
      let pinnedEntryChain: VerifiedDirectoryStep[] | null = null
      let verified = false
      try {
        await removeHostTree(entryPath, {
          signal,
          beforeAttempt: async () => {
            // Pin observed `dev:ino` for trash root and entry on attempt 0 so Windows retries reject replacements.
            const nextChain = await verifyDirectoryChain(
              pinnedEntryChain ?? [...verifiedTrashChain, { path: entryPath }],
              pinnedIdentities
            )
            if (!nextChain) {
              verified = false
              return false
            }
            pinnedEntryChain ??= nextChain
            verified = true
            return true
          }
        })
        if (verified) {
          removed += 1
          removedFromCandidate += 1
        }
      } catch (error) {
        if (!signal?.aborted) {
          console.warn(
            `[worktrees] Failed to sweep leftover worktree at ${candidate.trashRoot}/${entry}`,
            error
          )
        }
      }
    }
    if (
      !signal?.aborted &&
      removedFromCandidate === entries.length &&
      (await verifyDirectoryChain(verifiedTrashChain, pinnedIdentities)) !== null &&
      !signal?.aborted
    ) {
      await rmdir(toHostRemovalPath(candidate.trashRoot)).catch(() => {})
    }
  }
  if (removed > 0) {
    console.log(`[worktrees] Swept ${removed} leftover worktree director(ies) from a previous run`)
  }
  return { removed }
}

function directoryScopeKey(step: VerifiedDirectoryStep): string {
  return step.identity ?? normalizeSweepPath(step.canonicalPath ?? step.path)
}

/** Discover legacy trash beside flat or nested worktrees. */
async function collectLegacyTrashRoots(
  workspaceRoots: readonly WorktreeTrashSweepRootInput[],
  signal?: AbortSignal
): Promise<{
  candidates: LegacyTrashCandidate[]
  pinnedIdentities: PinnedDirectoryIdentities
}> {
  const pinnedIdentities = createPinnedDirectoryIdentities()
  const normalizedRoots: WorktreeTrashSweepRoot[] = []
  const seenRootKeys = new Set<string>()
  const nestedRepoDirectories = new Set<string>()

  for (const input of workspaceRoots) {
    if (signal?.aborted) {
      break
    }
    if (typeof input === 'string') {
      const resolved = normalizeSweepPath(input)
      if (seenRootKeys.has(resolved)) {
        continue
      }
      const step = await readVerifiedDirectoryStep(resolved)
      if (!step) {
        continue
      }
      seenRootKeys.add(resolved)
      recordPinnedIdentity(pinnedIdentities, step)
      normalizedRoots.push({
        path: resolved,
        verifiedChain: [step]
      })
      continue
    }
    const rootStep = input.verifiedChain.at(-1)
    if (!rootStep) {
      continue
    }
    if (input.verifiedChain.length > 1) {
      nestedRepoDirectories.add(directoryScopeKey(rootStep))
    }
    for (const step of input.verifiedChain) {
      recordPinnedIdentity(pinnedIdentities, step)
    }
    const resolved = normalizeSweepPath(input.path)
    if (seenRootKeys.has(resolved)) {
      continue
    }
    seenRootKeys.add(resolved)
    normalizedRoots.push({ path: resolved, verifiedChain: input.verifiedChain })
  }

  await resolvePinnedDirectoryStates(pinnedIdentities, signal)

  const candidates = new Map<string, LegacyTrashCandidate>()
  const addCandidate = (trashRoot: string, steps: readonly VerifiedDirectoryStep[]): void => {
    const key = normalizeSweepPath(trashRoot)
    if (candidates.has(key)) {
      return
    }
    const chain = applyPinnedIdentities(steps, pinnedIdentities)
    if (chain) {
      candidates.set(key, { trashRoot, chain })
    }
  }

  for (const root of normalizedRoots) {
    if (signal?.aborted) {
      break
    }
    const rootChain = applyPinnedIdentities(root.verifiedChain, pinnedIdentities)
    if (!rootChain || (await verifyDirectoryChain(rootChain, pinnedIdentities)) === null) {
      continue
    }
    const directTrashRoot = join(root.path, WORKTREE_TRASH_DIR_NAME)
    addCandidate(directTrashRoot, [...rootChain, { path: directTrashRoot }])
    // A nested repo container stays direct-only even through another workspace base's alias.
    const rootStep = rootChain.at(-1)
    if (rootStep && nestedRepoDirectories.has(directoryScopeKey(rootStep))) {
      continue
    }

    let entries
    try {
      entries = await readdirWithFileTypes(toHostRemovalPath(root.path))
    } catch {
      continue
    }
    let containerCount = 0
    for (const entry of entries) {
      if (containerCount >= LEGACY_TRASH_SWEEP_MAX_CONTAINERS) {
        break
      }
      if (
        !entry.isDirectory() ||
        entry.isSymbolicLink() ||
        entry.name === WORKTREE_TRASH_DIR_NAME ||
        WORKTREE_TRASH_SIBLING_PATTERN.test(entry.name)
      ) {
        continue
      }
      containerCount += 1
      const containerPath = join(root.path, entry.name)
      const containerTrashRoot = join(containerPath, WORKTREE_TRASH_DIR_NAME)
      addCandidate(containerTrashRoot, [
        ...rootChain,
        { path: containerPath },
        { path: containerTrashRoot }
      ])
    }
  }
  return { candidates: [...candidates.values()], pinnedIdentities }
}

/** Workspace roots and verified real nested repo containers of local git repos — every place Orca sweeps for legacy worktree trash. */
export async function collectWorktreeTrashSweepRoots(
  repos: readonly Repo[],
  settings: Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'>,
  options: SweepWorktreeTrashOptions = {}
): Promise<WorktreeTrashSweepRoot[]> {
  const { signal } = options
  const rootsByPath = new Map<string, WorktreeTrashSweepRoot>()
  const workspaceRootSteps = new Map<string, VerifiedDirectoryStep | null>()

  for (const repo of repos) {
    if (signal?.aborted) {
      break
    }
    if (!isRepoOnCatalogHost(repo) || isFolderRepo(repo) || parseWslPath(repo.path)) {
      continue
    }
    try {
      const pathSettings = getWorktreePathSettings(repo, settings)
      const workspaceRoot = computeWorkspaceRoot(repo.path, pathSettings)
      if (parseWslPath(workspaceRoot)) {
        continue
      }
      const workspaceKey = normalizeSweepPath(workspaceRoot)
      let workspaceStep = workspaceRootSteps.get(workspaceKey)
      if (workspaceStep === undefined) {
        workspaceStep = await readVerifiedDirectoryStep(workspaceKey)
        workspaceRootSteps.set(workspaceKey, workspaceStep)
      }
      if (!workspaceStep) {
        continue
      }
      if (!rootsByPath.has(workspaceKey)) {
        rootsByPath.set(workspaceKey, { path: workspaceKey, verifiedChain: [workspaceStep] })
      }
      if (!pathSettings.nestWorkspaces) {
        continue
      }
      const pathOps = getPathOps(repo.path)
      const repoName = pathOps.basename(repo.path).replace(/\.git$/, '')
      if (!repoName || repoName === '.' || repoName === '..') {
        continue
      }
      const repoRoot = pathOps.join(workspaceRoot, repoName)
      const repoKey = normalizeSweepPath(repoRoot)
      const existingRoot = rootsByPath.get(repoKey)
      if (existingRoot?.verifiedChain.length === 2) {
        continue
      }
      const repoStep = existingRoot?.verifiedChain[0] ?? (await readVerifiedDirectoryStep(repoKey))
      if (repoStep) {
        rootsByPath.set(repoKey, {
          path: repoKey,
          verifiedChain: [workspaceStep, repoStep]
        })
      }
    } catch {
      // A repo with an unusable configured base path simply has no trash root to sweep.
    }
  }
  return [...rootsByPath.values()]
}
