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
  makeVerifiedStep,
  normalizeSweepPath,
  readRealDirectoryIdentity,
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
    const verifiedChain = await verifyDirectoryChain(candidate.chain, pinnedIdentities)
    if (!verifiedChain || signal?.aborted) {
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
      const entryChain = [...verifiedChain, { path: entryPath, skipAliasScan: true }]
      let verified = false
      try {
        await removeHostTree(entryPath, {
          signal,
          beforeAttempt: async () => {
            // Re-verify on every attempt so Windows transient-lock retries and post-prepass alias replacements cannot slip through.
            verified =
              (await verifyDirectoryChain(entryChain, pinnedIdentities, {
                checkAllAliases: true
              })) !== null
            return verified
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
      (await verifyDirectoryChain(verifiedChain, pinnedIdentities, { checkAllAliases: true })) !==
        null &&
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

/** Discover legacy `.orca-worktree-trash` roots directly under each supplied root and one level down. */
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

  for (const input of workspaceRoots) {
    if (signal?.aborted) {
      break
    }
    if (typeof input === 'string') {
      const resolved = normalizeSweepPath(input)
      if (seenRootKeys.has(resolved)) {
        continue
      }
      const identity = await readRealDirectoryIdentity(resolved)
      if (identity === null) {
        continue
      }
      seenRootKeys.add(resolved)
      recordPinnedIdentity(pinnedIdentities, resolved, identity)
      normalizedRoots.push({
        path: resolved,
        verifiedChain: [makeVerifiedStep(resolved, identity)]
      })
      continue
    }
    if (input.verifiedChain.length === 0) {
      continue
    }
    for (const step of input.verifiedChain) {
      recordPinnedIdentity(pinnedIdentities, step.path, step.identity)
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
    if (!rootChain || !(await verifyDirectoryChain(rootChain, pinnedIdentities))) {
      continue
    }
    const directTrashRoot = join(root.path, WORKTREE_TRASH_DIR_NAME)
    addCandidate(directTrashRoot, [...rootChain, { path: directTrashRoot, skipAliasScan: true }])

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
        { path: containerTrashRoot, skipAliasScan: true }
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
  const workspaceRootIdentities = new Map<string, string | null>()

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
      let workspaceIdentity = workspaceRootIdentities.get(workspaceKey)
      if (workspaceIdentity === undefined) {
        workspaceIdentity = await readRealDirectoryIdentity(workspaceKey)
        workspaceRootIdentities.set(workspaceKey, workspaceIdentity)
      }
      if (workspaceIdentity === null) {
        continue
      }
      const workspaceStep = makeVerifiedStep(workspaceKey, workspaceIdentity)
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
      if (rootsByPath.has(repoKey)) {
        continue
      }
      const repoRootIdentity = await readRealDirectoryIdentity(repoRoot)
      if (repoRootIdentity !== null) {
        rootsByPath.set(repoKey, {
          path: repoRoot,
          verifiedChain: [workspaceStep, makeVerifiedStep(repoRoot, repoRootIdentity)]
        })
      }
    } catch {
      // A repo with an unusable configured base path simply has no trash root to sweep.
    }
  }
  return [...rootsByPath.values()]
}
