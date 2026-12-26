import { fingerprintString } from '#shared/text/string-fingerprint'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { useAppStore } from '@/store/index'
import { unsavedTextsOfWorkspaces } from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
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

/** File key and fingerprint of each copied text; outlives restarts, or every start would copy again. */
const copied = new Map<string, string>(readCopied())
let copying = false
let copyAgain = false

/** A kept worktree's files can't be saved, and without a row nobody can go back to them: each unsaved text also opens in its project. */
export async function copyUnsavedTextsOfKeptWorktrees(): Promise<void> {
  if (copying) {
    copyAgain = true
    return
  }
  copying = true
  try {
    do {
      copyAgain = false
      await copyTexts()
    } while (copyAgain)
  } finally {
    copying = false
  }
}

async function copyTexts(): Promise<void> {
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
    const known = copied.get(fileKey(draft))
    // One copy while the user still types there; leaving it brings the rest.
    if (known && (known === textKey(draft) || draft.worktreeId === state.activeWorktreeId)) {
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
        rememberCopy(draft)
      }
    }
  })
  showTextsOpenedOutOfView(
    [...openedIn.keys()].map((draft) => ({ worktreeId: draft.worktreeId, draft })),
    openedIn
  )
}

const fileKey = (draft: PersistedOpenFile): string => `${draft.worktreeId}\0${draft.filePath}`
const textKey = (draft: PersistedOpenFile): string =>
  fingerprintString(draft.dirtyDraftContent ?? '')

function rememberCopy(draft: PersistedOpenFile): void {
  copied.delete(fileKey(draft))
  copied.set(fileKey(draft), textKey(draft))
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...copied].slice(-MAX_COPIES)))
  } catch (error) {
    console.warn('[editor] could not remember a recovered text', error)
  }
}

function readCopied(): [string, string][] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored)
      ? stored.filter(
          (entry): entry is [string, string] =>
            Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string'
        )
      : []
  } catch {
    return []
  }
}
