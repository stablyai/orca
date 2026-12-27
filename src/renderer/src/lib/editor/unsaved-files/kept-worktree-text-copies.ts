import { fingerprintString } from '#shared/text/string-fingerprint'
import { windowsDriveSeparatorKey } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { shouldPersistWorkspaceSession } from '@/lib/workspace/persistence/workspace-session'
import { useAppStore } from '@/store/index'
import { unsavedTextsOfWorkspaces } from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import { isInSavedSession } from '@/store/slices/editor/closing/files-to-ask-about-on-close'
import {
  flushPurgedWorkspaceEdits,
  type ClosedUnsavedFile
} from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { reopenClosedUnsavedFiles } from './closed-unsaved-files-toast'
import { recoveredDraftPlace, siblingOfGoneWorkspace } from './gone-workspace-drafts'
import { showTextsOpenedOutOfView } from './text-opened-out-of-view-notice'

const STORAGE_KEY = 'orca:kept-worktree-text-copies'
const MAX_COPIES = 500

/** A kept worktree's files can't be saved, and without a row nobody can go back to them: each unsaved text also opens in its project. */
export function createKeptWorktreeTextCopier(): () => Promise<void> {
  // File key and fingerprint of each copied text; outlives restarts, or every start would copy again.
  const copied = new Map<string, string>(readCopied())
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
        await copyTexts(copied)
      } while (copyAgain)
    } finally {
      copying = false
    }
  }
}

async function copyTexts(copied: Map<string, string>): Promise<void> {
  const keptIds = Object.values(selectDetectedWorktreesByRepo(useAppStore.getState())).flatMap(
    (listing) => listing.keptWorktreeIds ?? []
  )
  if (!useAppStore.getState().workspaceSessionReady || keptIds.length === 0) {
    return
  }
  flushPurgedWorkspaceEdits(
    useAppStore.getState(),
    keptIds.map((id) => ({ id }))
  )
  const state = useAppStore.getState()
  const waiting = new Map<ClosedUnsavedFile, PersistedOpenFile>()
  for (const draft of unsavedTextsOfWorkspaces(state, new Set(keptIds))) {
    if (copied.get(fileKey(draft)) === textKey(draft)) {
      continue
    }
    const sibling = siblingOfGoneWorkspace(state, draft.worktreeId, undefined)
    if (sibling) {
      waiting.set(
        {
          fileId: `${draft.worktreeId}:${draft.filePath}`,
          filePath: draft.filePath,
          content: draft.dirtyDraftContent ?? '',
          ...recoveredDraftPlace(state, draft.worktreeId, sibling)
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
        copied.set(fileKey(draft), textKey(draft))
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

// A start can respell a workspace id from `C:\…` to `C:/…`, which must not copy its texts again.
const copyKey = (worktreeId: string, filePath: string): string =>
  `${windowsDriveSeparatorKey(worktreeId)}\0${filePath}`
const fileKey = (draft: PersistedOpenFile): string => copyKey(draft.worktreeId, draft.filePath)
const textKey = (draft: PersistedOpenFile): string =>
  fingerprintString(draft.dirtyDraftContent ?? '')

/** Only once the copies' text is saved: after a crash, one copy too many beats an empty one. */
async function rememberCopies(
  copied: ReadonlyMap<string, string>,
  copyIds: ReadonlySet<string>
): Promise<void> {
  try {
    await saveOpenDraftsNow()
    const state = useAppStore.getState()
    const isSaved = state.openFiles.every(
      (file) => !copyIds.has(file.id) || !file.isDirty || isInSavedSession(state, file)
    )
    if (isSaved && shouldPersistWorkspaceSession(state)) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...copied].slice(-MAX_COPIES)))
    }
  } catch (error) {
    console.warn('[editor] could not remember a recovered text', error)
  }
}

function readCopied(): [string, string][] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored)
      ? stored
          .filter(
            (entry): entry is [string, string] =>
              Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
          )
          .map(([key, text]) => {
            const [worktreeId, filePath = ''] = key.split('\0')
            return [copyKey(worktreeId, filePath), text]
          })
      : []
  } catch {
    return []
  }
}

export const copyUnsavedTextsOfKeptWorktrees = createKeptWorktreeTextCopier()
