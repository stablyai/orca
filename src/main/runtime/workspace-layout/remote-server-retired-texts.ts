// The unsaved texts of a paired server whose connection was retired: by Disconnect or a new pairing,
// neither of which says anything about them.

import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { foldRepeatedEditorFile } from '../../../shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { EDITOR_DRAFT_FIELDS } from '../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { omitStoredFields } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import {
  emptyOverlayBucket,
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  MIGRATED_WINDOW_KEY,
  MOVED_KEY_PREFIX,
  orderedWindowKeys,
  type PersistedServerOverlay
} from './remote-server-desktop-overlay-parse'
import { readableDraft, type StoredDraft } from './remote-server-draft-origins'
import { mergeDesktopOverlayIntoSession } from './remote-server-desktop-overlay-merge'
import type { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import type { PureClientPartitionsHooks } from './remote-server-layout-types'

type Drafts = NonNullable<PureClientDesktopOverlay['openFilesWithDrafts']>

/** Read like a moved text: beside what the saved session holds, and recovered when no tab takes it. */
const RETIRED_KEY = `${MOVED_KEY_PREFIX}retired`

const addDraft = (
  drafts: Record<string, PersistedOpenFile>,
  tabKey: string,
  file: PersistedOpenFile
): void => {
  const held = drafts[tabKey]
  drafts[tabKey] = held ? foldRepeatedEditorFile(held, file) : file
}

/**
 * Leaves in `entry` the texts no tab of a saving window shows. The others are returned for the saved
 * session, where windows save theirs until they settle on the server again.
 */
export function splitRetiredTexts(
  entry: PersistedServerOverlay,
  liveWindowKeys: readonly string[],
  savingWindowKeys = liveWindowKeys
): Drafts {
  const shown: Record<string, PersistedOpenFile> = {}
  const live = liveWindowKeys.flatMap((key) => entry.byWindow[key] ?? [])
  const isOlderCopy = (tabKey: string, draft: StoredDraft): boolean =>
    draft.continuedElsewhere === true &&
    live.some(({ drafts }) => drafts[tabKey] && !drafts[tabKey].continuedElsewhere)
  const kept = emptyOverlayBucket()
  for (const windowKey of orderedWindowKeys(entry.byWindow).toReversed()) {
    for (const [tabKey, draft] of Object.entries(entry.byWindow[windowKey]!.drafts)) {
      const isShown = savingWindowKeys.includes(windowKey) && !draft.waiting
      if (liveWindowKeys.includes(windowKey) && !draft.waiting && isOlderCopy(tabKey, draft)) {
        continue
      }
      addDraft(isShown ? shown : kept.drafts, tabKey, readableDraft(draft, undefined))
    }
    delete entry.byWindow[windowKey]
  }
  for (const [tabKey, file] of Object.entries(entry.byWindow[RETIRED_KEY]?.drafts ?? {})) {
    addDraft(kept.drafts, tabKey, file)
  }
  if (!isOverlayBucketEmpty(kept)) {
    entry.byWindow[RETIRED_KEY] = kept
  }
  entry.draftsInitialized = false
  const byWorkspace: Record<string, PersistedOpenFile[]> = {}
  for (const file of Object.values(shown)) {
    ;(byWorkspace[file.worktreeId] ??= []).push(file)
  }
  return byWorkspace
}

/** `stored` was read only after windows changed `entry` without having its texts, so those are kept beside theirs. */
export function addUnreadEntry(
  entry: PersistedServerOverlay,
  stored: PersistedServerOverlay
): void {
  for (const [windowKey, { browserPages, browserTabMeta, drafts }] of Object.entries(
    stored.byWindow
  )) {
    const isShared = windowKey === MIGRATED_WINDOW_KEY
    if (isShared) {
      const shared = (entry.byWindow[windowKey] ??= emptyOverlayBucket())
      shared.browserPages = { ...browserPages, ...shared.browserPages }
      shared.browserTabMeta = { ...browserTabMeta, ...shared.browserTabMeta }
    }
    const kept = (entry.byWindow[isShared ? RETIRED_KEY : windowKey] ??= emptyOverlayBucket())
    for (const [tabKey, draft] of Object.entries(drafts)) {
      addDraft(kept.drafts, tabKey, readableDraft(draft, undefined))
    }
  }
  for (const [windowKey, bucket] of Object.entries(entry.byWindow)) {
    if (isOverlayBucketEmpty(bucket) && !isStagedDraftsKey(windowKey)) {
      delete entry.byWindow[windowKey]
    }
  }
  entry.draftsInitialized ||= stored.draftsInitialized
  const handled = [...(stored.movesWithEditsHandled ?? []), ...(entry.movesWithEditsHandled ?? [])]
  if (handled.length > 0) {
    entry.movesWithEditsHandled = [...new Set(handled)]
  }
}

/** `savesToSession`: the windows' own saves already hold what they show. */
export function retireTexts(
  entry: PersistedServerOverlay,
  liveWindowKeys: readonly string[],
  savesToSession = false
): Drafts | null {
  if (savesToSession) {
    splitRetiredTexts(entry, liveWindowKeys)
    return null
  }
  // Another window can close with its server tabs, and the main window's next save would drop its text.
  return splitRetiredTexts(entry, liveWindowKeys, [MAIN_WINDOW_KEY])
}

/** `saved` was frozen while the windows used the server, so any text in it is an old copy. */
function savedSessionWithTexts(
  environmentId: string,
  saved: WorkspaceSessionState,
  texts: Drafts
): WorkspaceSessionState {
  const openFilesByWorktree = Object.fromEntries(
    Object.entries(saved.openFilesByWorktree ?? {}).map(([key, files]) => [
      key,
      files.map((file) => omitStoredFields(file, EDITOR_DRAFT_FIELDS))
    ])
  )
  return mergeDesktopOverlayIntoSession(
    environmentId,
    { ...saved, openFilesByWorktree },
    { openFilesWithDrafts: texts }
  )
}

export function handBackRetiredTexts(
  environmentId: string,
  overlay: RemoteServerDesktopOverlayStore,
  hooks: PureClientPartitionsHooks
): void {
  const texts = overlay.retire(environmentId)
  const hostId = toRuntimeExecutionHostId(environmentId)
  const saved = texts && hooks.readStoredSession?.(hostId)
  if (saved) {
    hooks.onHandBackToStore?.(hostId, savedSessionWithTexts(environmentId, saved, texts))
  }
}
