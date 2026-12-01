import { lstat, realpath } from 'node:fs/promises'
import type {
  AiVaultDeleteSessionResult,
  AiVaultSessionDeleteRemoval
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import {
  validateAiVaultSessionDeleteTarget,
  type ValidateAiVaultSessionDeleteTargetArgs
} from './session-delete-target'
import { tryDeleteWslUncPaths, WslDeleteValidationError } from '../../wsl/filesystem/wsl-unc-delete'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'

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
  const { agent, removals, witness } = validation

  try {
    // Batch same-distro WSL removals into one wsl.exe call with atomic pre-validation.
    const wslItems = [
      ...removals.map((removal) => ({
        path: removal.path,
        recursive: removal.kind === 'directory',
        approvedRoots: removal.roots
      })),
      ...(witness
        ? [
            {
              path: witness.path,
              recursive: false,
              approvedRoots: witness.roots,
              witnessOnly: true
            }
          ]
        : [])
    ]
    if (await tryDeleteWslUncPaths(wslItems)) {
      return { outcome: 'deleted' }
    }

    const realRootsCache = new Map<string, Promise<string>>()
    const ready: AiVaultSessionDeleteRemoval[] = []
    for (const removal of removals) {
      const inspection = await inspectLocalRemoval(removal, realRootsCache)
      if (inspection === 'missing') {
        continue
      }
      if (inspection !== 'ready') {
        return { outcome: 'rejected', agent, reason: inspection }
      }
      ready.push(removal)
    }
    if (witness && ready.length > 0) {
      const witnessInspection = await inspectLocalRemoval(witness, realRootsCache)
      if (witnessInspection === 'missing') {
        return { outcome: 'rejected', agent, reason: 'unexpected-target-kind' }
      }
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

// Missing companions or externally removed transcripts are successful, idempotent removals.
async function inspectLocalRemoval(
  removal: AiVaultSessionDeleteRemoval,
  realRootsCache: Map<string, Promise<string>>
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
    if (!realRoots.some((root) => isPathInsideOrEqual(root, realResolvedPath))) {
      return 'path-outside-known-roots'
    }
  }

  return 'ready'
}

function isENOTDIR(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}
