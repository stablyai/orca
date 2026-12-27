// A scan that leaves a workspace out proves no removal, so its unsaved texts stay saved until the window recovers them.

import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import {
  holdsUnsavedText,
  unsavedDraftFiles
} from '../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { editorTabShowsFile } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { structuralValuesEqual } from '../../../shared/collections/structural-value-equality'
import type { RecoveredText, ReopenedText } from '../../../shared/workspace-session/recovered-text'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { HostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { repairRestoredSessions } from './tab-terminal-pane-binding-repair'
import { wasWorkspaceRemovedInOrca } from '../../workspaces/removal/workspaces-removed-in-orca'

/** Whether a workspace a scan of its host left out keeps its texts; a paired host's are its own. */
export function keepsTextsWhenMissing(
  hostIdOf: (workspaceId: string) => ExecutionHostId | undefined
): (ownerKey: string) => boolean {
  return (ownerKey) => {
    const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(ownerKey)
    const hostId = hostIdOf(workspaceId)
    return (
      hostId !== undefined &&
      parseExecutionHostId(hostId)?.kind !== 'runtime' &&
      !wasWorkspaceRemovedInOrca(hostId, workspaceId)
    )
  }
}

/** As `keepsTextsWhenMissing`; an id two hosts share names no single saved session. */
export function keepsTextsOfMissingTargets(
  repos: readonly Pick<Repo, 'id'>[],
  targets: readonly HostWorktreeTarget[]
): (ownerKey: string) => boolean {
  return keepsTextsWhenMissing((workspaceId) => {
    const repoId = getRepoIdFromWorktreeId(workspaceId)
    return repos.filter((repo) => repo.id === repoId).length === 1
      ? targets.find((target) => target.id === workspaceId)?.hostId
      : undefined
  })
}

function hasTab(session: WorkspaceSessionState, key: string, file: PersistedOpenFile): boolean {
  return (
    session.unifiedTabs?.[key]?.some(({ entityId }) =>
      editorTabShowsFile(entityId, file, file.worktreeId)
    ) ?? false
  )
}

/**
 * Every unsaved text of a missing workspace; a paired server's copy is that server's to keep. A clean file
 * that had its tab stays until the next start: the window may not have saved its first text yet.
 */
function missingWorkspaceTexts(
  files: readonly PersistedOpenFile[],
  staysClean: (file: PersistedOpenFile) => boolean
): PersistedOpenFile[] {
  return files
    .filter((file) => !file.runtimeEnvironmentId && (holdsUnsavedText(file) || staysClean(file)))
    .map((file) => {
      const [text, ...strandedDrafts] = unsavedDraftFiles([file])
      return {
        ...(text ?? file),
        fromProjectMove: true,
        workspaceMissing: true,
        ...(strandedDrafts.length > 0
          ? {
              strandedDrafts: strandedDrafts.map((draft) => ({ ...draft, workspaceMissing: true }))
            }
          : {})
      }
    })
}

/** `after` a removal of `ownerKeys` from `before`, with their unsaved texts put back. */
export function withMissingWorkspaceTexts(
  before: WorkspaceSessionState,
  after: WorkspaceSessionState,
  ownerKeys: Iterable<string>
): WorkspaceSessionState {
  const kept = [...ownerKeys].flatMap((key) => {
    const texts = missingWorkspaceTexts(before.openFilesByWorktree?.[key] ?? [], (file) =>
      before.unifiedTabs?.[key] ? hasTab(before, key, file) : file.workspaceMissing === true
    )
    return texts.length > 0 ? [[key, texts] as const] : []
  })
  return kept.length === 0
    ? after
    : {
        ...after,
        openFilesByWorktree: { ...after.openFilesByWorktree, ...Object.fromEntries(kept) }
      }
}

/** Nothing is left to drop: a rescan must not rewrite the session. */
export function holdsOnlyMissingWorkspaceTexts(
  session: WorkspaceSessionState,
  ownerKey: string
): boolean {
  const files = session.openFilesByWorktree?.[ownerKey] ?? []
  return (
    files.length > 0 &&
    files.every((file) => file.workspaceMissing === true) &&
    !session.tabsByWorktree?.[ownerKey] &&
    !session.unifiedTabs?.[ownerKey] &&
    !session.browserTabsByWorktree?.[ownerKey]
  )
}

/** Files kept for a first text that no window saved in the last run. */
export function dropTextlessMissingFilesAtLoad(state: PersistedState): PersistedState {
  return repairRestoredSessions(state, (session) => {
    const saved = Object.entries(session.openFilesByWorktree ?? {})
    const kept = saved.map(([key, files]) => {
      const left = files.filter(
        (file) => !file.workspaceMissing || holdsUnsavedText(file) || hasTab(session, key, file)
      )
      return [key, left.length === files.length ? files : left] as const
    })
    return kept.some(([, files], index) => files !== saved[index]![1])
      ? {
          ...session,
          openFilesByWorktree: Object.fromEntries(kept.filter(([, files]) => files.length > 0))
        }
      : session
  })
}

/** `file` without the recovered texts; its own stays while its tab shows it. */
function withoutTexts(
  file: PersistedOpenFile,
  recovered: ReadonlySet<string>,
  isOpen: boolean
): PersistedOpenFile[] {
  const isWaiting = (draft: PersistedOpenFile): boolean =>
    draft.dirtyDraftContent !== undefined && !recovered.has(draft.dirtyDraftContent)
  const { strandedDrafts: _all, dirtyDraftContent: _text, ...clean } = file
  if (isOpen) {
    const { strandedDrafts, ...own } = file
    const waiting = strandedDrafts?.filter(isWaiting) ?? []
    return [waiting.length > 0 ? { ...own, strandedDrafts: waiting } : own]
  }
  const [text, ...waiting] = unsavedDraftFiles([file]).filter(isWaiting)
  if (!text) {
    return file.workspaceMissing ? [] : [clean]
  }
  const { strandedDrafts: _nested, ...own } = text
  return [{ ...clean, ...own, ...(waiting.length > 0 ? { strandedDrafts: waiting } : {}) }]
}

type FileName = Pick<PersistedOpenFile, 'worktreeId' | 'filePath'>
type ByFile<T> = Map<string, Map<string, T[]>>

function addToFile<T>(byFile: ByFile<T>, { worktreeId, filePath }: FileName, value: T): void {
  const byPath = byFile.get(worktreeId) ?? new Map<string, T[]>()
  byFile.set(worktreeId, byPath)
  const values = byPath.get(filePath)
  if (values) {
    values.push(value)
  } else {
    byPath.set(filePath, [value])
  }
}

function ofFile<T>(byFile: ByFile<T>, { worktreeId, filePath }: FileName): readonly T[] {
  return byFile.get(worktreeId)?.get(filePath) ?? []
}

/** The window saved these texts in files of their own, so the waiting copies go; undefined when none was left. */
export function withoutRecoveredTexts(
  session: WorkspaceSessionState,
  recovered: readonly RecoveredText[]
): { openFilesByWorktree: Record<string, PersistedOpenFile[]>; changed: Set<string> } | undefined {
  const openFilesByWorktree = { ...session.openFilesByWorktree }
  const changed = new Set<string>()
  const contentsByFile: ByFile<string> = new Map()
  for (const text of recovered) {
    addToFile(contentsByFile, text, text.content)
  }
  for (const [key, files] of Object.entries(openFilesByWorktree)) {
    const kept = files.flatMap((file) => {
      const contents = ofFile(contentsByFile, file)
      return contents.length === 0 || file.runtimeEnvironmentId
        ? [file]
        : withoutTexts(file, new Set(contents), hasTab(session, key, file))
    })
    if (structuralValuesEqual(kept, files)) {
      continue
    }
    changed.add(key)
    if (kept.length > 0) {
      openFilesByWorktree[key] = kept
    } else {
      delete openFilesByWorktree[key]
    }
  }
  return changed.size > 0 ? { openFilesByWorktree, changed } : undefined
}

/** The saved sessions hold the text in its new file too, and none that waits with it is locked. */
function canForgetWaitingText(
  partitions: readonly { session: WorkspaceSessionState; isFenced: boolean }[],
  text: ReopenedText
): boolean {
  let isStored = !text.nowIn
  for (const { session, isFenced } of partitions) {
    const left = withoutRecoveredTexts(session, [text])
    if (left && isFenced) {
      return false
    }
    // Looked up in what would be left: a new file can have the path of the waiting copy.
    isStored ||= Object.values((left ?? session).openFilesByWorktree ?? {})
      .flat()
      .some(
        (file) =>
          !file.runtimeEnvironmentId &&
          file.worktreeId === text.nowIn?.worktreeId &&
          file.filePath === text.nowIn.filePath &&
          file.dirtyDraftContent === text.nowIn.content
      )
  }
  return isStored
}

type SavedFile = { ownerKey: string; file: PersistedOpenFile }

/** Per text, whether it can be forgotten. */
export function forgettableWaitingTexts(
  partitions: readonly { session: WorkspaceSessionState; isFenced: boolean }[],
  texts: readonly ReopenedText[]
): boolean[] {
  const indexed = partitions.map((partition) => {
    const savedByFile: ByFile<SavedFile> = new Map()
    for (const [ownerKey, files] of Object.entries(partition.session.openFilesByWorktree ?? {})) {
      for (const file of files) {
        addToFile(savedByFile, file, { ownerKey, file })
      }
    }
    return { ...partition, savedByFile }
  })
  return texts.map((text) =>
    canForgetWaitingText(
      indexed.map(({ session, isFenced, savedByFile }) => {
        const saved = new Set(
          [text, ...(text.nowIn ? [text.nowIn] : [])].flatMap((name) => ofFile(savedByFile, name))
        )
        const filesByOwner = new Map<string, PersistedOpenFile[]>()
        for (const { ownerKey, file } of saved) {
          filesByOwner.set(ownerKey, [...(filesByOwner.get(ownerKey) ?? []), file])
        }
        return {
          session: { ...session, openFilesByWorktree: Object.fromEntries(filesByOwner) },
          isFenced
        }
      }),
      text
    )
  )
}
