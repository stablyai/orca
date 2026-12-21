import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultDeleteSessionResult,
  AiVaultSessionDeleteRemoval,
  AiVaultSessionDeleteWitness
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  isAntigravityConversationOwnedOrUnknown,
  withAntigravitySlotTurn
} from '../../antigravity/antigravity-session-slot-lookup'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import * as agyPaths from '../scanners/antigravity/session-scanner-antigravity-paths'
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
  const slotDir =
    validation.agent === 'antigravity' &&
    agyPaths.isAntigravitySessionSlotTranscriptPath(validation.resolvedPath)
      ? agyPaths.antigravityHomeDirFromTranscriptPath(validation.resolvedPath)
      : null
  return slotDir
    ? withAntigravitySlotTurn(slotDir, () =>
        executeAiVaultSessionDelete(validation, removePath, slotDir)
      )
    : executeAiVaultSessionDelete(validation, removePath, null)
}

async function executeAiVaultSessionDelete(
  validation: Extract<ReturnType<typeof validateAiVaultSessionDeleteTarget>, { allowed: true }>,
  removePath: AiVaultSessionPathRemover,
  slotDir: string | null
): Promise<AiVaultDeleteSessionResult> {
  const { agent, removals, witnesses } = validation

  try {
    const convId = slotDir
      ? agyPaths.antigravityConversationIdFromTranscriptPath(validation.resolvedPath)
      : null
    const dataDir = slotDir && hasAppEnvironment() ? getProfileUserDataPath() : null
    if (slotDir) {
      if (convId && (await isAntigravityConversationOwnedOrUnknown(convId, dataDir))) {
        return { outcome: 'rejected', agent, reason: 'session-in-use' }
      }
      for (const dir of [slotDir, join(slotDir, 'brain')]) {
        const st = await lstat(dir).catch((e: unknown) =>
          isENOENT(e) ? null : isENOTDIR(e) ? 'not-dir' : Promise.reject(e)
        )
        if (st === 'not-dir' || (st && (st.isSymbolicLink() || !st.isDirectory()))) {
          const reason =
            st !== 'not-dir' && st.isSymbolicLink()
              ? 'path-outside-known-roots'
              : 'unexpected-target-kind'
          return { outcome: 'rejected', agent, reason }
        }
      }
    }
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
    const ready: AiVaultSessionDeleteRemoval[] = []
    for (const removal of removals) {
      const inspection = await inspectLocalRemoval(removal, realRootsCache, agent)
      if (inspection === 'missing') {
        continue
      }
      if (inspection !== 'ready') {
        return { outcome: 'rejected', agent, reason: inspection }
      }
      ready.push(removal)
    }
    if (witnesses && witnesses.length > 0 && ready.length > 0) {
      const witnessInspection = await inspectLocalWitnesses(witnesses, realRootsCache)
      if (witnessInspection !== 'ready') {
        return { outcome: 'rejected', agent, reason: witnessInspection }
      }
    }
    if (convId && (await isAntigravityConversationOwnedOrUnknown(convId, dataDir))) {
      return { outcome: 'rejected', agent, reason: 'session-in-use' }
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
  realRootsCache: Map<string, Promise<string>>
): Promise<'ready' | 'unexpected-target-kind' | 'path-outside-known-roots'> {
  let foundValid = false
  for (const witness of witnesses) {
    const { path, roots } = witness
    const inspection = await inspectLocalRemoval(
      { path, kind: witness.kind === 'file' ? 'file' : 'directory', roots },
      realRootsCache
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
    for (const name of names.filter(agyPaths.isAntigravityChunkFileName)) {
      const chunkInspection = await inspectLocalRemoval(
        { path: join(path, name), kind: 'file', roots },
        realRootsCache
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

// Missing companions or externally removed transcripts are successful, idempotent removals.
async function inspectLocalRemoval(
  removal: AiVaultSessionDeleteRemoval,
  realRootsCache: Map<string, Promise<string>>,
  agent?: AiVaultAgent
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
    if (!withinAllowedRoot) {
      // The scan lists Claude project folders linked directly under a root, so delete accepts them too.
      if (agent !== 'claude') {
        return 'path-outside-known-roots'
      }
      const { isInsideLinkedSessionFolder } = await import('../discovery/session-root-child-links')
      if (!(await isInsideLinkedSessionFolder(removal.roots, removal.path))) {
        return 'path-outside-known-roots'
      }
      // A linked folder can hold more than Claude's files, so a directory there is only removed
      // beside the session transcript it belongs to.
      const transcript = await lstat(`${removal.path}.jsonl`).catch(() => null)
      if (removal.kind === 'directory' && !transcript?.isFile()) {
        return 'missing'
      }
    }
  }

  return 'ready'
}

function isENOTDIR(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}
