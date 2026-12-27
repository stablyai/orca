import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { fingerprintString } from '#shared/text/string-fingerprint'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isKeptWorktree } from '@/store/slices/worktrees/listing/kept-worktree-ids-by-host'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { unsavedTextsOfWorkspaces } from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import {
  isInSavedSession,
  isKeptOnlyHere
} from '@/store/slices/editor/closing/files-to-ask-about-on-close'
import {
  flushPurgedWorkspaceEdits,
  type ClosedUnsavedFile
} from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { reopenClosedUnsavedFiles } from './closed-unsaved-files-toast'
import {
  recoveredDraftPlace,
  siblingOfGoneWorkspace,
  type DraftWorkspace
} from './gone-workspace-drafts'
import { showTextsOpenedOutOfView } from './text-opened-out-of-view-notice'

const STORAGE_KEY = 'orca:kept-worktree-text-copies'
const MAX_COPIES = 500

/** A kept worktree's files can't be saved, and without a row nobody can go back to them: each unsaved text also opens in its project. */
export function createKeptWorktreeTextCopier(): () => Promise<void> {
  // Each copied text by file key; outlives restarts, or every start would copy again.
  const copied = new Map(readCopied())
  const listedAgain = new Set<string>()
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
        await copyTexts(copied, listedAgain)
      } while (copyAgain)
    } finally {
      copying = false
    }
  }
}

async function copyTexts(copied: Map<string, Copy>, listedAgain: Set<string>): Promise<void> {
  const keptIds = Object.values(selectDetectedWorktreesByRepo(useAppStore.getState())).flatMap(
    (listing) => listing.keptWorktreeIds ?? []
  )
  noteListedAgain(copied, listedAgain)
  if (!useAppStore.getState().workspaceSessionReady || keptIds.length === 0) {
    return
  }
  await forgetDiscardedCopies(copied, listedAgain, keptIds)
  flushPurgedWorkspaceEdits(
    useAppStore.getState(),
    keptIds.map((id) => ({ id }))
  )
  const state = useAppStore.getState()
  const waiting = new Map<ClosedUnsavedFile, PersistedOpenFile>()
  for (const draft of unsavedTextsOfWorkspaces(state, new Set(keptIds))) {
    if (copied.get(fileKey(draft))?.text === textKey(draft)) {
      continue
    }
    const place =
      siblingOfGoneWorkspace(state, draft.worktreeId, undefined) ??
      activePlace(state, draft.worktreeId)
    if (place) {
      waiting.set(
        {
          fileId: `${draft.worktreeId}:${draft.filePath}`,
          filePath: draft.filePath,
          content: draft.dirtyDraftContent ?? '',
          ...recoveredDraftPlace(state, draft.worktreeId, place)
        },
        draft
      )
    }
  }
  const openedIn = new Map<PersistedOpenFile, string>()
  await reopenClosedUnsavedFiles([...waiting.keys()], {
    asDirtyDrafts: true,
    onOpened: (file, openFileId) => {
      const draft = waiting.get(file)
      if (draft) {
        openedIn.set(draft, openFileId)
        copied.delete(fileKey(draft))
        copied.set(fileKey(draft), {
          text: textKey(draft),
          path: useAppStore.getState().openFiles.find(({ id }) => id === openFileId)?.filePath
        })
      }
    }
  })
  showTextsOpenedOutOfView(
    [...openedIn.keys()].map((draft) => ({ worktreeId: draft.worktreeId, draft })),
    openedIn
  )
  if (openedIn.size > 0) {
    await rememberCopies(copied, new Set(openedIn.values()))
  }
}

/** A project with nothing else to open in, as a bare one: the workspace on screen, unless another host has the project too. */
function activePlace(state: AppState, worktreeId: string): DraftWorkspace | null {
  const activeId = state.activeWorktreeId
  return activeId &&
    isKeptOnlyHere(state, worktreeId) &&
    !isKeptWorktree(state, activeId) &&
    !state.getKnownWorktreeById(activeId, LOCAL_EXECUTION_HOST_ID)?.isBare &&
    getResolvedExecutionHostIdForWorktree(state, activeId) === LOCAL_EXECUTION_HOST_ID &&
    isWorkspaceOwnedByThisWindow(activeId, LOCAL_EXECUTION_HOST_ID)
    ? { worktreeId: activeId, executionHostId: LOCAL_EXECUTION_HOST_ID }
    : null
}

function noteListedAgain(copied: ReadonlyMap<string, Copy>, listedAgain: Set<string>): void {
  const state = useAppStore.getState()
  for (const key of copied.keys()) {
    const worktreeId = worktreeIdOfKey(key)
    const rows = selectWorktreesByRepo(state)[getRepoIdFromWorktreeId(worktreeId)]
    if (rows?.some(({ id }) => id === worktreeId)) {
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
  for (const worktreeId of keptIds.filter((id) => listedAgain.delete(id))) {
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
const fileKey = (draft: PersistedOpenFile): string => `${draft.worktreeId}\0${draft.filePath}`
const textKey = (draft: PersistedOpenFile): string =>
  fingerprintString(draft.dirtyDraftContent ?? '')

/** Only once the copies' text is saved: after a crash, one copy too many beats an empty one. */
async function rememberCopies(
  copied: ReadonlyMap<string, Copy>,
  copyIds: ReadonlySet<string>
): Promise<void> {
  try {
    await saveOpenDraftsNow()
    const state = useAppStore.getState()
    const isSaved = state.openFiles.every(
      (file) => !copyIds.has(file.id) || !file.isDirty || isInSavedSession(state, file)
    )
    if (isSaved && shouldPersistWorkspaceSession(state)) {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(
          [...copied].slice(-MAX_COPIES).map(([key, { text, path }]) => [key, text, path ?? null])
        )
      )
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
          return typeof key === 'string' && typeof text === 'string'
            ? [[key, { text, path: typeof path === 'string' ? path : undefined }]]
            : []
        })
      : []
  } catch {
    return []
  }
}

export const copyUnsavedTextsOfKeptWorktrees = createKeptWorktreeTextCopier()
