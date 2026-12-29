// What this desktop keeps for workspaces a server's list leaves out: a list that omits one, or is empty
// for a moment, is no proof that it was removed.

import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import {
  isOverlayBucketEmpty,
  isStagedDraftsKey,
  type PersistedServerOverlay,
  type WindowOverlayBucket
} from './remote-server-desktop-overlay-parse'
import type { StoredDraft } from './remote-server-draft-origins'

export type ListedLayouts = Readonly<Record<string, PublishedWorkspaceLayout | undefined>>
export type ListedLayoutOf = (workspaceKey: string) => PublishedWorkspaceLayout | undefined

/** Marked like a moved text: when its workspace returns without the file's tab, windows recover it. */
export function asUnlistedText(draft: StoredDraft): StoredDraft {
  return draft.fromProjectMove ? draft : { ...draft, fromProjectMove: true }
}

/** Marked, and its workspace is back without the file's tab: no window closed it. */
function hasLostTab(draft: StoredDraft, layoutOf: ListedLayoutOf | undefined): boolean {
  const layout = draft.fromProjectMove ? layoutOf?.(draft.worktreeId) : undefined
  return layout !== undefined && !layout.editorFiles.some((f) => f.filePath === draft.filePath)
}

/** Whether what a window lets go of was closed by nobody: its workspace went missing, or a browser tab lives on elsewhere. */
export function notClosedCheck(
  bucket: WindowOverlayBucket,
  workspacesGone: readonly string[] | undefined,
  heldOutside: {
    browserTab?: (id: string) => boolean
    browserAnnotation?: (pageId: string) => boolean
    layoutOf?: ListedLayoutOf
  } = {}
): {
  draft: (own: StoredDraft | undefined) => boolean
  browserTab: (browserTabId: string) => boolean
  browserAnnotation: (pageId: string) => boolean
} {
  const gone = new Set(workspacesGone)
  // Asked again for the tab's meta, after its pages moved.
  const browserTabs = new Set(
    Object.entries(bucket.browserPages).flatMap(([browserTabId, pages]) =>
      gone.has(pages[0]?.worktreeId ?? '') ? [browserTabId] : []
    )
  )
  return {
    draft: (own) =>
      own !== undefined &&
      !own.waiting &&
      (gone.has(own.worktreeId) || hasLostTab(own, heldOutside.layoutOf)),
    browserTab: (browserTabId) =>
      browserTabs.has(browserTabId) || heldOutside.browserTab?.(browserTabId) === true,
    browserAnnotation: (pageId) =>
      gone.has(bucket.browserAnnotations[pageId]?.worktreeId ?? '') ||
      heldOutside.browserAnnotation?.(pageId) === true
  }
}

/** Marks the texts of every workspace the server's list leaves out. */
export function markUnlistedTexts(entry: PersistedServerOverlay, listed: ListedLayouts): boolean {
  let changed = false
  for (const [windowKey, { drafts }] of Object.entries(entry.byWindow)) {
    if (isStagedDraftsKey(windowKey)) {
      continue
    }
    for (const [tabKey, draft] of Object.entries(drafts)) {
      if (!draft.fromProjectMove && !listed[draft.worktreeId]) {
        drafts[tabKey] = asUnlistedText(draft)
        changed = true
      }
    }
  }
  return changed
}

/** Workspaces removed here, until the server lists them anew: windows still letting go of one keep nothing. */
export class WorkspacesRemovedHere {
  private readonly leftListByEnv = new Map<string, Map<string, boolean>>()

  note(environmentId: string, workspaceKeys: readonly string[], layoutOf?: ListedLayoutOf): void {
    const leftList = this.leftListByEnv.get(environmentId) ?? new Map<string, boolean>()
    this.leftListByEnv.set(environmentId, leftList)
    for (const key of workspaceKeys) {
      leftList.set(key, !layoutOf?.(key))
    }
  }

  noteListed(environmentId: string, listed: ListedLayouts): void {
    const leftList = this.leftListByEnv.get(environmentId)
    for (const [key, hasLeft] of leftList ?? []) {
      if (!listed[key]) {
        leftList?.set(key, true)
      } else if (hasLeft) {
        leftList?.delete(key)
      }
    }
  }

  /** The patch without the missing workspaces that were removed here. */
  withoutRemoved(
    environmentId: string,
    patch: PureClientDesktopOverlayPatch
  ): PureClientDesktopOverlayPatch {
    const { workspacesGone, ...rest } = patch
    const removed = this.leftListByEnv.get(environmentId)
    const gone = workspacesGone?.filter((key) => !removed?.has(key))
    return { ...rest, ...(gone?.length ? { workspacesGone: gone } : {}) }
  }

  forget(environmentId: string): void {
    this.leftListByEnv.delete(environmentId)
  }
}

export function draftWorkspaceKeys(entry: PersistedServerOverlay | undefined): string[] {
  return Object.values(entry?.byWindow ?? {}).flatMap(({ drafts }) =>
    Object.values(drafts).map((draft) => draft.worktreeId)
  )
}

export function removeWorkspacesFromOverlayEntry(
  entry: PersistedServerOverlay,
  removedWorktreeIds: readonly string[]
): boolean {
  if (removedWorktreeIds.length === 0) {
    return false
  }
  const removed = new Set(removedWorktreeIds)
  let changed = false
  for (const [winKey, bucket] of Object.entries(entry.byWindow)) {
    for (const [tabKey, file] of Object.entries(bucket.drafts)) {
      if (removed.has(file.worktreeId)) {
        delete bucket.drafts[tabKey]
        changed = true
      }
    }
    for (const [wsId, pages] of Object.entries(bucket.browserPages)) {
      const worktreeId = pages[0]?.worktreeId
      if (worktreeId && removed.has(worktreeId)) {
        delete bucket.browserPages[wsId]
        delete bucket.browserTabMeta[wsId]
        changed = true
      }
    }
    for (const [pageId, entry] of Object.entries(bucket.browserAnnotations)) {
      if (removed.has(entry.worktreeId)) {
        delete bucket.browserAnnotations[pageId]
        changed = true
      }
    }
    // An empty staged bucket still waits for text first typed while a move commits.
    if (isOverlayBucketEmpty(bucket) && !isStagedDraftsKey(winKey)) {
      delete entry.byWindow[winKey]
    }
  }
  return changed
}
