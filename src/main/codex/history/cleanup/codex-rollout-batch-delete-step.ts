import { rm, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { rolloutNames, rolloutStem, type RolloutName } from './codex-rollout-names'
import { freedBytesOf, readName, readNames, type NameState } from './codex-rollout-name-states'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
import { isEmptyLegacyCopyName, legacyCopyAsideNames } from './codex-rollout-legacy-copy-names'
import { isOpenInCodex } from './codex-rollout-writer-lock'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import type {
  CodexRolloutHistoryReferences,
  OwnFolderUnlink
} from './codex-rollout-history-references'
import {
  isOutsideProtectedRoots,
  resolveProtectedRoots,
  type ProtectedRoot,
  type RolloutHomes
} from './codex-rollout-protected-roots'

export type RolloutTarget = { agent: AiVaultAgent; filePath: string }
export type DeleteResult = { deleted: number; failed: number; freedBytes: number }

export type CodexRolloutDeleteKeptReason =
  | 'openInCodex'
  | 'forkIndexIncomplete'
  | 'forkReferenced'
  | 'relistCap'
  | 'protectedRoot'
  | 'changedDuringSweep'
  | 'alreadyGone'

export type NoteRolloutKept = (reason: CodexRolloutDeleteKeptReason, count?: number) => void
type RemoveNameOutcome = 'removed' | 'protected' | 'absent'

export type PreparedRollout = {
  target: RolloutTarget
  stem: string
  rolloutId: string
  homesKey: string
  names: RolloutName[]
  protectedRoots: ProtectedRoot[]
  found: NameState[]
  versions: Map<string, string>
}

const homesKeyOf = (homes: readonly string[]): string => homes.join('\0')

async function removeName(
  path: string,
  realFolder: string,
  protectedRoots: readonly ProtectedRoot[],
  unlinks: OwnFolderUnlink[]
): Promise<RemoveNameOutcome> {
  try {
    if (!(await isOutsideProtectedRoots(path, protectedRoots))) {
      return 'protected'
    }
    // Unlink only ever removes the name: never a folder, never a link's target.
    await unlink(path)
    unlinks.push({ folder: realFolder, fileName: basename(path) })
    return 'removed'
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
}

async function removeCopyMarker(
  path: string,
  protectedRoots: readonly ProtectedRoot[]
): Promise<void> {
  if (await isOutsideProtectedRoots(path, protectedRoots)) {
    await rm(path, { force: true })
  }
}

export async function prepareRolloutForDeletion(
  target: RolloutTarget,
  listHomes: () => Promise<RolloutHomes>,
  shouldDelete: (target: RolloutTarget) => Promise<boolean>,
  references: CodexRolloutHistoryReferences,
  result: DeleteResult,
  defer: (rolloutId: string, target: RolloutTarget) => void,
  batchHomes: Set<string>,
  noteKept?: NoteRolloutKept
): Promise<PreparedRollout | null> {
  try {
    const listed = await listHomes()
    const { homes } = listed
    const stem = rolloutStem(homes, target.filePath)
    if (!stem) {
      result.failed += 1
      return null
    }
    if (await isOpenInCodex(homes, stem)) {
      noteKept?.('openInCodex')
      return null
    }
    const rolloutId = codexPhysicalRolloutId(stem)
    if (!rolloutId) {
      noteKept?.('forkIndexIncomplete')
      return null
    }
    if (!(await references.prepare(homes))) {
      noteKept?.('forkIndexIncomplete')
      return null
    }
    if (await references.isReferenced(rolloutId)) {
      defer(rolloutId, target)
      return null
    }
    if (await references.refreshBlocked(homes)) {
      noteKept?.('relistCap')
      return null
    }
    const names = [
      ...rolloutNames(homes, stem),
      ...legacyCopyAsideNames(resolveOrcaManagedCodexHomePath(), stem)
    ]
    const protectedRoots = await resolveProtectedRoots(listed, stem)
    const found = await readNames(names)
    const checked = new Set<string>()
    for (const state of found) {
      if (
        state.content === null ||
        checked.has(state.content) ||
        isEmptyLegacyCopyName(state.path, state.size)
      ) {
        continue
      }
      checked.add(state.content)
      if (!(await shouldDelete({ agent: 'codex', filePath: state.path }))) {
        return null
      }
    }
    if (checked.size === 0) {
      noteKept?.('alreadyGone')
      return null
    }
    const current = await readNames(names)
    const versions = new Map(found.map((state) => [state.path, state.version]))
    if (
      current.length !== found.length ||
      current.some((state) => versions.get(state.path) !== state.version)
    ) {
      noteKept?.('changedDuringSweep')
      return null
    }
    for (const home of homes) {
      batchHomes.add(home)
    }
    return {
      target,
      stem,
      rolloutId,
      homesKey: homesKeyOf(homes),
      names,
      protectedRoots,
      found,
      versions
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    console.warn('[workspace-cleanup] Failed to delete Codex rollout:', target.filePath, error)
    result.failed += 1
    return null
  }
}

export async function unlinkPreparedRollout(
  item: PreparedRollout,
  listHomes: () => Promise<RolloutHomes>,
  stillAllowed: () => Promise<boolean>,
  references: CodexRolloutHistoryReferences,
  result: DeleteResult,
  deletedPaths: string[],
  released: string[],
  unlinks: OwnFolderUnlink[],
  defer: (rolloutId: string, target: RolloutTarget) => void,
  noteKept?: NoteRolloutKept
): Promise<void> {
  if (await references.isReferenced(item.rolloutId)) {
    defer(item.rolloutId, item.target)
    return
  }
  const release = await holdCodexRolloutForDeletion(item.target.filePath)
  try {
    // Re-check under the hold: an account added mid-batch may hold a new link to this rollout.
    const { homes } = await listHomes()
    if (homesKeyOf(homes) !== item.homesKey || !(await stillAllowed())) {
      noteKept?.('changedDuringSweep')
      return
    }
    const removed: NameState[] = []
    let keptByProtectedRoot = false
    // Links first: removing a link's target first would read as the link having changed.
    const order = [...item.found].sort((a, b) => Number(a.isHardLink) - Number(b.isHardLink))
    try {
      for (const { name } of order) {
        const state = await readName(name)
        if (!state) {
          continue
        }
        if (state.version !== item.versions.get(name.path)) {
          noteKept?.('changedDuringSweep')
          return
        }
        if (await isOpenInCodex(homes, item.stem)) {
          noteKept?.('openInCodex')
          return
        }
        const outcome = await removeName(state.path, state.realFolder, item.protectedRoots, unlinks)
        if (outcome === 'removed') {
          removed.push(state)
          deletedPaths.push(state.path)
        } else if (outcome === 'protected') {
          keptByProtectedRoot = true
        }
      }
    } finally {
      result.freedBytes += freedBytesOf(removed)
    }
    if (removed.length === 0) {
      noteKept?.(keptByProtectedRoot ? 'protectedRoot' : 'alreadyGone')
      return
    }
    result.deleted += 1
    // A name left (in the import folder) still reads its own parent.
    if ((await readNames(item.names)).length === 0) {
      const freed = await references.forget(
        item.rolloutId,
        item.names.map((name) => name.path)
      )
      if (freed) {
        released.push(freed)
      }
    }
    await removeCopyMarker(
      join(resolveOrcaManagedCodexHomePath(), '.orca-session-copies', `${item.stem}.json`),
      item.protectedRoots
    ).catch(() => undefined)
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    console.warn('[workspace-cleanup] Failed to delete Codex rollout:', item.target.filePath, error)
    result.failed += 1
  } finally {
    release()
  }
}
