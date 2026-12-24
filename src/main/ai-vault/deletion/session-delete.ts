import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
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
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { getAiVaultWslHomeDirs } from '../discovery/ai-vault-scan-roots'
import { tryDeleteWslUncPaths, WslDeleteValidationError } from '../../wsl/filesystem/wsl-unc-delete'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'

/** Desktop moves to Trash; a plain-Node host has none, so it removes permanently after the user confirmed. */
export type AiVaultSessionPathRemover = (removal: AiVaultSessionDeleteRemoval) => Promise<void>

const deletionTurns = new Map<string, Promise<void>>()

// Remove companions first so partial failure leaves the transcript visible for retry.
export function deleteAiVaultSessionFile(
  args: ValidateAiVaultSessionDeleteTargetArgs,
  removePath: AiVaultSessionPathRemover,
  onAlreadyAbsent?: () => void
): Promise<AiVaultDeleteSessionResult>
export function deleteAiVaultSessionFile(
  args: ValidateAiVaultSessionDeleteTargetArgs,
  removePath: AiVaultSessionPathRemover,
  onAlreadyAbsent: () => void,
  shouldDelete: () => Promise<boolean>
): Promise<AiVaultDeleteSessionResult | null>
export async function deleteAiVaultSessionFile(
  args: ValidateAiVaultSessionDeleteTargetArgs,
  removePath: AiVaultSessionPathRemover,
  onAlreadyAbsent?: () => void,
  shouldDelete?: () => Promise<boolean>
): Promise<AiVaultDeleteSessionResult | null> {
  const validation = validateAiVaultSessionDeleteTarget(args)
  if (!validation.allowed) {
    if (shouldDelete && !(await shouldDelete())) {
      return null
    }
    return { outcome: 'rejected', agent: validation.agent, reason: validation.reason }
  }
  const slotDir =
    validation.agent === 'antigravity' &&
    agyPaths.isAntigravitySessionSlotTranscriptPath(validation.resolvedPath)
      ? agyPaths.antigravityHomeDirFromTranscriptPath(validation.resolvedPath)
      : null
  const run = async (): Promise<AiVaultDeleteSessionResult | null> => {
    // Cleanup eligibility may change while another request is moving this session to Trash.
    if (shouldDelete && !(await shouldDelete())) {
      return null
    }
    // Profiles and allowed roots can change while waiting for the turn or eligibility check.
    const current = validateAiVaultSessionDeleteTarget(
      isWslUncPath(validation.resolvedPath)
        ? { ...args, wslHomeDirs: await getAiVaultWslHomeDirs() }
        : args
    )
    if (!current.allowed) {
      return { outcome: 'rejected', agent: current.agent, reason: current.reason }
    }
    if (
      current.agent !== validation.agent ||
      current.resolvedPath !== validation.resolvedPath ||
      current.removals.at(-1)?.path !== validation.removals.at(-1)?.path
    ) {
      return { outcome: 'rejected', agent: validation.agent, reason: 'path-outside-known-roots' }
    }
    return executeAiVaultSessionDelete(current, removePath, slotDir, onAlreadyAbsent)
  }
  if (slotDir) {
    return withAntigravitySlotTurn(slotDir, run)
  }
  // Concurrent retries must inspect the primary again after its previous removal, including
  // directory-backed transcripts reached through different files in the same conversation.
  const primary = validation.removals.at(-1)?.path ?? validation.resolvedPath
  // Claude profiles may link their projects directories to a common history.
  const key = validation.agent === 'claude' ? basename(primary).toLowerCase() : primary
  return runKeyedSerializedOperation(deletionTurns, normalizeRuntimePathForComparison(key), run)
}

async function executeAiVaultSessionDelete(
  validation: Extract<ReturnType<typeof validateAiVaultSessionDeleteTarget>, { allowed: true }>,
  removePath: AiVaultSessionPathRemover,
  slotDir: string | null,
  onAlreadyAbsent?: () => void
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
    if (await tryDeleteWslUncPaths(wslItems, onAlreadyAbsent)) {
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
    if (witnesses && witnesses.length > 0 && ready.length > 0) {
      const witnessInspection = await inspectLocalWitnesses(witnesses, realRootsCache)
      if (witnessInspection !== 'ready') {
        return { outcome: 'rejected', agent, reason: witnessInspection }
      }
    }
    if (convId && (await isAntigravityConversationOwnedOrUnknown(convId, dataDir))) {
      return { outcome: 'rejected', agent, reason: 'session-in-use' }
    }
    // The delete plan puts the transcript (or its owning directory) after its companions.
    const primary = removals.at(-1)
    let removed = false
    for (const removal of ready) {
      try {
        await removePath(removal)
        removed = removal === primary
      } catch (error) {
        if (!isENOENT(error)) {
          throw error
        }
      }
    }
    if (!removed) {
      onAlreadyAbsent?.()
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
    const withinAllowedRoot = realRoots.some(
      (root) =>
        isPathInsideOrEqual(root, realResolvedPath) &&
        (removal.kind !== 'directory' ||
          normalizeRuntimePathForComparison(realResolvedPath) !==
            normalizeRuntimePathForComparison(root))
    )
    if (!withinAllowedRoot) {
      return 'path-outside-known-roots'
    }
  }

  return 'ready'
}

function isENOTDIR(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}
