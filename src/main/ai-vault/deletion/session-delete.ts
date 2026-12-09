import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AiVaultDeleteSessionResult,
  AiVaultSessionDeleteRemoval,
  AiVaultSessionDeleteWitness
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { isAntigravityChunkFileName } from '../scanners/antigravity/session-scanner-antigravity-paths'
import {
  validateAiVaultSessionDeleteTarget,
  type ValidateAiVaultSessionDeleteTargetArgs
} from './session-delete-target'
import { tryDeleteWslUncPaths, WslDeleteValidationError } from '../../wsl/filesystem/wsl-unc-delete'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { isInsideLinkedSessionFolder } from '../discovery/session-root-child-links'

/** Desktop moves to Trash; a plain-Node host has none, so it removes permanently after the user confirmed. */
export type AiVaultSessionPathRemover = (removal: AiVaultSessionDeleteRemoval) => Promise<void>

// Remove companions first so partial failure leaves the transcript visible for retry.
export async function deleteAiVaultSessionFile(
  args: ValidateAiVaultSessionDeleteTargetArgs,
  removePath: AiVaultSessionPathRemover
): Promise<AiVaultDeleteSessionResult> {
  const validation = validateAiVaultSessionDeleteTarget(args)
  if (!validation.allowed) {
    return { outcome: 'rejected', agent: validation.agent, reason: validation.reason }
  }
  const { agent, removals, witnesses } = validation

  try {
    // Batch same-distro WSL removals into one wsl.exe call with atomic pre-validation.
    const wslItems = [
      ...removals.map((removal) => ({
        path: removal.path,
        recursive: removal.kind === 'directory',
        approvedRoots: removal.roots
      })),
      ...(witnesses ?? []).map((witness) => ({
        path: witness.path,
        recursive: witness.kind === 'chunk-directory',
        approvedRoots: witness.roots,
        witnessOnly: true
      }))
    ]
    if (await tryDeleteWslUncPaths(wslItems)) {
      return { outcome: 'deleted' }
    }

    const realRootsCache = new Map<string, Promise<string>>()
    // History lists Claude project folders linked directly under a root, so delete accepts them too.
    const inspect: LocalRemovalContext = {
      realRootsCache,
      linkedSessionFolders: agent === 'claude'
    }
    const ready: AiVaultSessionDeleteRemoval[] = []
    for (const removal of removals) {
      const inspection = await inspectLocalRemoval(removal, inspect)
      if (inspection === 'missing') {
        continue
      }
      if (inspection !== 'ready') {
        return { outcome: 'rejected', agent, reason: inspection }
      }
      ready.push(removal)
    }
    if (witnesses && witnesses.length > 0 && ready.length > 0) {
      const witnessInspection = await inspectLocalWitnesses(witnesses, inspect)
      if (witnessInspection !== 'ready') {
        return { outcome: 'rejected', agent, reason: witnessInspection }
      }
    }
    for (const removal of ready) {
      try {
        await removePath(removal)
      } catch (error) {
        if (!isENOENT(error)) {
          throw error
        }
      }
    }
    return { outcome: 'deleted' }
  } catch (error) {
    if (error instanceof WslDeleteValidationError) {
      return { outcome: 'rejected', agent, reason: error.reason }
    }
    return {
      outcome: 'failed',
      agent,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

// One valid candidate proves the session, but every candidate on disk must be valid, as in the WSL batch check.
async function inspectLocalWitnesses(
  witnesses: readonly AiVaultSessionDeleteWitness[],
  context: LocalRemovalContext
): Promise<'ready' | 'unexpected-target-kind' | 'path-outside-known-roots'> {
  let foundValid = false
  for (const witness of witnesses) {
    const { path, roots } = witness
    const inspection = await inspectLocalRemoval(
      { path, kind: witness.kind === 'file' ? 'file' : 'directory', roots },
      context
    )
    if (inspection === 'missing') {
      continue
    }
    if (inspection !== 'ready') {
      return inspection
    }
    if (witness.kind === 'file') {
      foundValid = true
      continue
    }
    let names: string[]
    try {
      names = await readdir(path)
    } catch (error) {
      if (isENOENT(error)) {
        continue
      }
      throw error
    }
    for (const name of names.filter(isAntigravityChunkFileName)) {
      const chunkInspection = await inspectLocalRemoval(
        { path: join(path, name), kind: 'file', roots },
        context
      )
      if (chunkInspection === 'missing') {
        continue
      }
      if (chunkInspection !== 'ready') {
        return chunkInspection
      }
      foundValid = true
    }
  }
  return foundValid ? 'ready' : 'unexpected-target-kind'
}

type LocalRemovalContext = {
  realRootsCache: Map<string, Promise<string>>
  linkedSessionFolders: boolean
}

// Missing companions or externally removed transcripts are successful, idempotent removals.
async function inspectLocalRemoval(
  removal: AiVaultSessionDeleteRemoval,
  { realRootsCache, linkedSessionFolders }: LocalRemovalContext
): Promise<'missing' | 'ready' | 'unexpected-target-kind' | 'path-outside-known-roots'> {
  let stats
  try {
    stats = await lstat(removal.path)
  } catch (error) {
    if (isENOENT(error)) {
      return 'missing'
    }
    if (isENOTDIR(error)) {
      return 'unexpected-target-kind'
    }
    throw error
  }
  // lstat rejects symlink leaves without dereferencing them.
  const kindMatches = removal.kind === 'file' ? stats.isFile() : stats.isDirectory()
  if (!kindMatches) {
    return 'unexpected-target-kind'
  }

  let realResolvedPath: string
  try {
    realResolvedPath = await realpath(removal.path)
  } catch (error) {
    if (isENOENT(error)) {
      return 'missing'
    }
    throw error
  }
  // Resolve parents and roots to catch symlink escapes while allowing symlinked session roots.
  if (realResolvedPath !== removal.path) {
    const realRoots = await Promise.all(
      removal.roots.map((root) => {
        let pending = realRootsCache.get(root)
        if (!pending) {
          pending = realpath(root).catch(() => root)
          realRootsCache.set(root, pending)
        }
        return pending
      })
    )
    const withinAllowedRoot = realRoots.some(
      (root) =>
        isPathInsideOrEqual(root, realResolvedPath) &&
        (removal.kind !== 'directory' ||
          normalizeRuntimePathForComparison(realResolvedPath) !==
            normalizeRuntimePathForComparison(root))
    )
    if (
      !withinAllowedRoot &&
      !(
        linkedSessionFolders &&
        (await someAsync(removal.roots, (root) => isInsideLinkedSessionFolder(root, removal.path)))
      )
    ) {
      return 'path-outside-known-roots'
    }
  }

  return 'ready'
}

async function someAsync<T>(
  items: readonly T[],
  predicate: (item: T) => Promise<boolean>
): Promise<boolean> {
  for (const item of items) {
    if (await predicate(item)) {
      return true
    }
  }
  return false
}

function isENOTDIR(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}
