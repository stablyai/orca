import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { fingerprintString } from '#shared/text/string-fingerprint'
import { windowsDriveSeparatorKey } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { isRecoveredFileName } from '@/lib/editor/file-operations/create-untitled-markdown'
import { basename } from '@/lib/path'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isKeptWorktree } from '@/store/slices/worktrees/listing/kept-worktree-ids-by-host'
import { worktreeMatchesHost } from '@/store/slices/worktrees/listing/worktree-host-ownership'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { unsavedTextsOfWorkspaces } from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import { isInSavedSession } from '@/store/slices/editor/closing/files-to-ask-about-on-close'
import {
  flushPurgedWorkspaceEdits,
  type ClosedUnsavedFile
} from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { reopenClosedUnsavedFiles } from './closed-unsaved-files-toast'
import { recoveredDraftPlace, siblingOfGoneWorkspace } from './gone-workspace-drafts'
import { showTextsLeftInKeptWorktrees } from './kept-worktree-text-notice'
import { warnOfTextsOnlyInWindow } from './kept-worktree-text-warning'
import { showTextsOpenedOutOfView } from './text-opened-out-of-view-notice'
import { currentUnsavedText } from './removal-unsaved-editor-files'

const STORAGE_KEY = 'orca:kept-worktree-text-copies'
const MAX_COPIES = 500

/** A kept worktree's files can't be saved, and without a row nobody can go back to them: each unsaved text also opens in its project. */
export function createKeptWorktreeTextCopier(): () => Promise<void> {
  // Each copied text by file key; outlives restarts, or every start would copy again.
  const copied = new Map(readCopied())
  const listedAgain = new Set<string>()
  const unremembered = new Set<string>()
  let copying = false
  let copyAgain = false
  return async () => {
    if (copying) {
      copyAgain = true
      return
    }
    copying = true
    try {
      do {
        copyAgain = false
        await copyTexts(copied, listedAgain, unremembered)
      } while (copyAgain)
    } finally {
      copying = false
    }
  }
}

async function copyTexts(
  copied: Map<string, Copy>,
  listedAgain: Set<string>,
  unremembered: Set<string>
): Promise<void> {
  const listings = Object.values(selectDetectedWorktreesByRepo(useAppStore.getState()))
  // Of every host: the warning also needs the pending edits of paired workspaces.
  const keptIds = listings.flatMap((listing) => listing.keptWorktreeIds ?? [])
  const localKeptIds = listings.flatMap(
    (listing) => listing.keptWorktreeIdsByHost?.[LOCAL_EXECUTION_HOST_ID] ?? []
  )
  noteListedAgain(copied, listedAgain, localKeptIds)
  if (!useAppStore.getState().workspaceSessionReady || keptIds.length === 0) {
    if (keptIds.length === 0) {
      warnOfTextsOnlyInWindow(() => false)
      await showTextsLeftInKeptWorktrees([])
    }
    return
  }
  await forgetDiscardedCopies(copied, listedAgain, localKeptIds)
  flushPurgedWorkspaceEdits(
    useAppStore.getState(),
    keptIds.map((id) => ({ id }))
  )
  const state = useAppStore.getState()
  const waiting = new Map<ClosedUnsavedFile, PersistedOpenFile>()
  const openedIn = new Map<PersistedOpenFile, string>()
  const noteCopy = (draft: PersistedOpenFile, openFileId: string): void => {
    openedIn.set(draft, openFileId)
    unremembered.add(openFileId)
    copied.delete(fileKey(draft))
    copied.set(fileKey(draft), {
      text: textKey(draft),
      path: useAppStore.getState().openFiles.find(({ id }) => id === openFileId)?.filePath
    })
  }
  const uncopied = unsavedTextsOfWorkspaces(state, new Set(localKeptIds)).filter(
    (draft) => copied.get(fileKey(draft))?.text !== textKey(draft)
  )
  for (const draft of uncopied) {
    const workspace = siblingOfGoneWorkspace(state, draft.worktreeId, undefined)
    // With only a paired host's workspaces listed, the copy would open on that host.
    if (workspace?.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const place = recoveredDraftPlace(state, draft.worktreeId, workspace)
    const openCopy = openCopyOf(state, draft, place.recoveredFrom)
    if (openCopy) {
      noteCopy(draft, openCopy)
      continue
    }
    waiting.set(
      {
        fileId: `${draft.worktreeId}:${draft.filePath}`,
        filePath: draft.filePath,
        content: draft.dirtyDraftContent ?? '',
        ...place
      },
      draft
    )
  }
  await reopenClosedUnsavedFiles([...waiting.keys()], {
    asDirtyDrafts: true,
    onOpened: (file, openFileId) => {
      const draft = waiting.get(file)
      if (draft) {
        noteCopy(draft, openFileId)
      }
    }
  })
  showTextsOpenedOutOfView(
    [...openedIn.keys()].map((draft) => ({ worktreeId: draft.worktreeId, draft })),
    openedIn
  )
  // A start can save nothing until its session is read completely.
  if (shouldPersistWorkspaceSession(useAppStore.getState())) {
    if (unremembered.size > 0) {
      await rememberCopies(copied, unremembered)
    }
    await showTextsLeftInKeptWorktrees(uncopied.filter((draft) => !openedIn.has(draft)))
  }
  // Last, so that no other notice covers it.
  warnOfTextsOnlyInWindow(
    (file, text) =>
      !file.runtimeEnvironmentId &&
      text !== undefined &&
      copied.get(fileKey(file))?.text === fingerprintString(text)
  )
}

/** Already open from a start that ended before it was remembered: another copy at every such start would pile up. */
function openCopyOf(
  state: AppState,
  draft: PersistedOpenFile,
  recoveredFrom: string | undefined
): string | undefined {
  const repoId = getRepoIdFromWorktreeId(draft.worktreeId)
  return state.openFiles.find(
    (file) =>
      file.isDirty &&
      file.mode === 'edit' &&
      getRepoIdFromWorktreeId(file.worktreeId) === repoId &&
      !isKeptWorktree(state, file.worktreeId) &&
      isRecoveredFileName(basename(file.filePath), draft.filePath, recoveredFrom) &&
      currentUnsavedText(state, file) === draft.dirtyDraftContent
  )?.id
}

function noteListedAgain(
  copied: ReadonlyMap<string, Copy>,
  listedAgain: Set<string>,
  keptIds: readonly string[]
): void {
  const state = useAppStore.getState()
  // Git may list `C:/w/a` while `C:\w\a` is still kept: that is no return.
  const kept = new Set(keptIds.map(windowsDriveSeparatorKey))
  for (const key of copied.keys()) {
    const worktreeId = worktreeIdOfKey(key)
    const rows = selectWorktreesByRepo(state)[getRepoIdFromWorktreeId(worktreeId)]
    if (
      !kept.has(worktreeId) &&
      rows?.some(
        (row) =>
          windowsDriveSeparatorKey(row.id) === worktreeId &&
          worktreeMatchesHost(row, LOCAL_EXECUTION_HOST_ID)
      )
    ) {
      listedAgain.add(worktreeId)
    }
  }
}

/** Kept once more: a text whose copy the user threw away meanwhile needs a new one. */
async function forgetDiscardedCopies(
  copied: Map<string, Copy>,
  listedAgain: Set<string>,
  keptIds: readonly string[]
): Promise<void> {
  for (const worktreeId of keptIds.map(windowsDriveSeparatorKey)) {
    if (!listedAgain.delete(worktreeId)) {
      continue
    }
    for (const [key, { path }] of copied) {
      if (worktreeIdOfKey(key) === worktreeId && path && (await isGone(path))) {
        copied.delete(key)
      }
    }
  }
}

async function isGone(filePath: string): Promise<boolean> {
  if (useAppStore.getState().openFiles.some((file) => file.filePath === filePath)) {
    return false
  }
  try {
    return !(await window.api.fs.pathExists({ filePath }))
  } catch {
    return false
  }
}

/** The copied text's fingerprint and the file its copy opened as. */
type Copy = { text: string; path?: string }
const worktreeIdOfKey = (key: string): string => key.slice(0, key.indexOf('\0'))
// A start can respell a workspace id from `C:\…` to `C:/…`, which must not copy its texts again.
const copyKey = (worktreeId: string, filePath: string): string =>
  `${windowsDriveSeparatorKey(worktreeId)}\0${filePath}`
const fileKey = (file: Pick<PersistedOpenFile, 'worktreeId' | 'filePath'>): string =>
  copyKey(file.worktreeId, file.filePath)
const textKey = (draft: PersistedOpenFile): string =>
  fingerprintString(draft.dirtyDraftContent ?? '')

/** Only once the copies' text is saved: after a crash, one copy too many beats an empty one. */
async function rememberCopies(
  copied: ReadonlyMap<string, Copy>,
  copyIds: Set<string>
): Promise<void> {
  try {
    await saveOpenDraftsNow()
    const state = useAppStore.getState()
    const isSaved = state.openFiles.every(
      (file) => !copyIds.has(file.id) || !file.isDirty || isInSavedSession(state, file)
    )
    if (isSaved) {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(
          [...copied].slice(-MAX_COPIES).map(([key, { text, path }]) => [key, text, path ?? null])
        )
      )
      copyIds.clear()
    }
  } catch (error) {
    console.warn('[editor] could not remember a recovered text', error)
  }
}

function readCopied(): [string, Copy][] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored)
      ? stored.flatMap((entry: unknown): [string, Copy][] => {
          const [key, text, path]: unknown[] = Array.isArray(entry) ? entry : []
          if (typeof key !== 'string' || typeof text !== 'string') {
            return []
          }
          const [worktreeId, filePath = ''] = key.split('\0')
          return [
            [
              copyKey(worktreeId, filePath),
              { text, path: typeof path === 'string' ? path : undefined }
            ]
          ]
        })
      : []
  } catch {
    return []
  }
}

export const copyUnsavedTextsOfKeptWorktrees = createKeptWorktreeTextCopier()
