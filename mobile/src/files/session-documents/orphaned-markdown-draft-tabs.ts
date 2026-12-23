import { hashMarkdownContent } from '../../../../src/shared/editor/markdown/mobile-markdown-document'
import {
  getDocumentEditDraftSnapshot,
  markdownTabDraftKey,
  type PersistedMarkdownDraft
} from '../../drafts/document-edit-draft-rows'
import type { WorkspaceDraftScope } from '../../drafts/durable-draft-rows'
import type { MarkdownDocState } from './session-document-state'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import type { MobileSessionTerminalListModel } from '../../terminal/session/inventory/use-mobile-session-terminal-list'

type MarkdownSessionTab = Extract<MobileSessionTab, { type: 'markdown' }>

export type OrphanedMarkdownDraftSource = {
  readonly tabId: string
  readonly title: string
  readonly relativePath: string
  readonly filePath: string
}

function fallbackMarkdownTitle(relativePath: string, filePath: string): string {
  const path = relativePath || filePath
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) || 'Markdown'
}

// Keep phone-local document drafts reachable after desktop tab removal or rename so users can copy/discard them.
export function orphanedMarkdownDraftTabs(
  nextTabs: readonly MobileSessionTab[],
  currentTabs: readonly MobileSessionTab[],
  markdownDocs: ReadonlyMap<string, MarkdownDocState>,
  activeTabId: string | null,
  options?: {
    hasActiveDraft?: (tabId: string) => boolean
    persistedDrafts?: readonly OrphanedMarkdownDraftSource[]
  }
): MarkdownSessionTab[] {
  const presentTabIds = new Set(nextTabs.map((tab) => tab.id))
  const seenTabIds = new Set<string>()
  const orphaned: MarkdownSessionTab[] = []

  for (const tab of currentTabs) {
    if (tab.type !== 'markdown' || presentTabIds.has(tab.id) || seenTabIds.has(tab.id)) {
      continue
    }
    const doc = markdownDocs.get(tab.id)
    const isLiveDirty = doc?.status === 'ready' && doc.isDirty
    const hasOfferOrDraft = options?.hasActiveDraft?.(tab.id) === true
    if (!isLiveDirty && !hasOfferOrDraft) {
      continue
    }
    seenTabIds.add(tab.id)
    const { tabReference: _ref, tabReferenceSource: _src, ...withoutReference } = tab
    orphaned.push({ ...withoutReference, isActive: tab.id === activeTabId })
  }

  for (const draft of options?.persistedDrafts ?? []) {
    if (presentTabIds.has(draft.tabId) || seenTabIds.has(draft.tabId)) {
      continue
    }
    seenTabIds.add(draft.tabId)
    orphaned.push({
      type: 'markdown',
      id: draft.tabId,
      title: draft.title || fallbackMarkdownTitle(draft.relativePath, draft.filePath),
      filePath: draft.filePath,
      relativePath: draft.relativePath,
      isDirty: false,
      isActive: draft.tabId === activeTabId,
      documentVersion: ''
    })
  }

  return orphaned
}

export type OrphanedMarkdownDraft = PersistedMarkdownDraft & {
  /** True when the draft comes from live unsaved editor state that may not match an un-dismissed stored offer. */
  readonly isLiveDirty?: true
}

const docContentHashCache = new WeakMap<MarkdownDocState, string>()

function cachedDocBaseHash(doc: Extract<MarkdownDocState, { status: 'ready' }>): string {
  const cached = docContentHashCache.get(doc)
  if (cached !== undefined) {
    return cached
  }
  const hash = hashMarkdownContent(doc.content)
  docContentHashCache.set(doc, hash)
  return hash
}

/**
 * Matches a renamed host Markdown tab to a unique orphaned workspace draft whose base content matches.
 * Empty files and ambiguous multi-draft matches return null so drafts are never offered on unrelated files.
 */
export function matchOrphanedMarkdownDraftByBaseHash(
  hostContent: string,
  orphanedDrafts: readonly OrphanedMarkdownDraft[],
  hostBaseHash?: string | null
): OrphanedMarkdownDraft | null {
  if (hostContent.length === 0 || orphanedDrafts.length === 0) {
    return null
  }
  const baseHash = hostBaseHash ?? hashMarkdownContent(hostContent)
  let match: OrphanedMarkdownDraft | null = null
  for (const draft of orphanedDrafts) {
    if (draft.baseHash !== baseHash || draft.content === hostContent) {
      continue
    }
    if (match !== null) {
      return null
    }
    match = draft
  }
  return match
}

/** Merges persisted and live in-memory orphaned drafts in O(orphans), keeping `persistedDrafts` identity when unchanged. */
export function collectOrphanedMarkdownDrafts(args: {
  scope: WorkspaceDraftScope
  sessionTabs: readonly MobileSessionTab[]
  markdownDocs: ReadonlyMap<string, MarkdownDocState>
  orphanedTabIds: ReadonlySet<string>
  persistedDrafts: readonly PersistedMarkdownDraft[]
}): readonly OrphanedMarkdownDraft[] | undefined {
  const { scope, sessionTabs, markdownDocs, orphanedTabIds, persistedDrafts } = args
  if (orphanedTabIds.size === 0 && persistedDrafts.length === 0) {
    return undefined
  }
  if (orphanedTabIds.size === 0) {
    return persistedDrafts.length > 0 ? persistedDrafts : undefined
  }
  let byTabId: Map<string, OrphanedMarkdownDraft> | null = null
  const persistedById = new Map(persistedDrafts.map((draft) => [draft.tabId, draft]))
  for (const tabId of orphanedTabIds) {
    const slotDraft = getDocumentEditDraftSnapshot(markdownTabDraftKey(scope, tabId))
    const doc = markdownDocs.get(tabId)
    const isLiveDirty = doc?.status === 'ready' && doc.isDirty
    if (!isLiveDirty && !slotDraft) {
      continue
    }
    const existing = persistedById.get(tabId)
    if (
      !isLiveDirty &&
      slotDraft &&
      existing &&
      existing.content === slotDraft.content &&
      existing.baseHash === slotDraft.baseHash &&
      existing.savedAt === slotDraft.savedAt
    ) {
      continue
    }
    const tab = sessionTabs.find(
      (candidate): candidate is MarkdownSessionTab =>
        candidate.type === 'markdown' && candidate.id === tabId
    )
    if (!tab) {
      continue
    }
    if (!byTabId) {
      byTabId = new Map<string, OrphanedMarkdownDraft>()
      for (const draft of persistedDrafts) {
        byTabId.set(draft.tabId, draft)
      }
    }
    if (isLiveDirty) {
      byTabId.set(tabId, {
        tabId,
        title: tab.title,
        relativePath: tab.relativePath,
        filePath: tab.filePath,
        refreshedAt: 0,
        content: doc.localContent,
        baseHash: cachedDocBaseHash(doc),
        savedAt: slotDraft?.savedAt ?? existing?.savedAt ?? 0,
        isLiveDirty: true
      })
    } else if (slotDraft) {
      byTabId.set(tabId, {
        tabId,
        title: tab.title,
        relativePath: tab.relativePath,
        filePath: tab.filePath,
        refreshedAt: 0,
        ...slotDraft
      })
    }
  }
  if (!byTabId) {
    return persistedDrafts.length > 0 ? persistedDrafts : undefined
  }
  return byTabId.size > 0 ? Array.from(byTabId.values()) : undefined
}

export function mergeDiscoveredOrphanedDrafts(args: {
  existing: readonly PersistedMarkdownDraft[]
  loaded: readonly PersistedMarkdownDraft[]
  checkedTabIds: ReadonlySet<string>
  presentTabIds: ReadonlySet<string>
  discardedTabIds: ReadonlySet<string>
}): PersistedMarkdownDraft[] {
  const { existing, loaded, checkedTabIds, presentTabIds, discardedTabIds } = args
  const byTabId = new Map<string, PersistedMarkdownDraft>()
  for (const draft of existing) {
    if (
      !checkedTabIds.has(draft.tabId) &&
      !presentTabIds.has(draft.tabId) &&
      !discardedTabIds.has(draft.tabId)
    ) {
      byTabId.set(draft.tabId, draft)
    }
  }
  for (const draft of loaded) {
    if (!presentTabIds.has(draft.tabId) && !discardedTabIds.has(draft.tabId)) {
      byTabId.set(draft.tabId, draft)
    }
  }
  return Array.from(byTabId.values()).sort((a, b) => b.savedAt - a.savedAt)
}

export const persistedDraftsEqual = (
  a: readonly OrphanedMarkdownDraft[],
  b: readonly OrphanedMarkdownDraft[]
): boolean =>
  a.length === b.length &&
  a.every(
    (d, i) =>
      d.tabId === b[i].tabId &&
      d.savedAt === b[i].savedAt &&
      d.baseHash === b[i].baseHash &&
      d.content === b[i].content &&
      d.title === b[i].title &&
      d.relativePath === b[i].relativePath &&
      d.filePath === b[i].filePath &&
      d.isLiveDirty === b[i].isLiveDirty
  )

export type OrphanedMarkdownDraftsScope = Pick<
  MobileSessionTerminalListModel,
  | 'hostId'
  | 'worktreeId'
  | 'sessionTabsRef'
  | 'setSessionTabs'
  | 'markdownDocsRef'
  | 'setMarkdownDocs'
  | 'activeSessionTabIdRef'
  | 'selectedSessionTabIdRef'
  | 'activeSessionTabTypeRef'
  | 'setActiveSessionTabId'
  | 'appliedSessionTabsRevisionRef'
  | 'switchSessionTabRef'
>

export function liveHostTabIds(
  s: OrphanedMarkdownDraftsScope,
  startRevision: number,
  orphanedIds: ReadonlySet<string>,
  markdownOnly = false
): string[] {
  if (s.appliedSessionTabsRevisionRef.current <= startRevision) {
    return []
  }
  return s.sessionTabsRef.current
    .filter((t) => !orphanedIds.has(t.id) && (!markdownOnly || t.type === 'markdown'))
    .map((t) => t.id)
}

export function selectFirstOrphanedTab(
  s: OrphanedMarkdownDraftsScope,
  baseTabs: readonly MobileSessionTab[],
  orphanedTabs: readonly MobileSessionTab[]
): void {
  if (
    s.activeSessionTabIdRef.current !== null ||
    baseTabs.length > 0 ||
    orphanedTabs.length === 0
  ) {
    return
  }
  const first = orphanedTabs[0]
  s.selectedSessionTabIdRef.current = first.id
  s.activeSessionTabTypeRef.current = first.type
  s.activeSessionTabIdRef.current = first.id
  s.setActiveSessionTabId(first.id)
}

export function removeOrphanedTabFromScope(s: OrphanedMarkdownDraftsScope, tabId: string): void {
  if (s.markdownDocsRef.current.has(tabId)) {
    const nextDocs = new Map(s.markdownDocsRef.current)
    nextDocs.delete(tabId)
    s.markdownDocsRef.current = nextDocs
    s.setMarkdownDocs?.((prev) => {
      if (!prev.has(tabId)) {
        return prev
      }
      const next = new Map(prev)
      next.delete(tabId)
      return next
    })
  }
  const prev = s.sessionTabsRef.current
  const index = prev.findIndex((t) => t.id === tabId)
  if (index === -1) {
    return
  }
  const landing =
    s.activeSessionTabIdRef.current === tabId ? (prev[index + 1] ?? prev[index - 1]) : undefined
  const remaining = prev.filter((t) => t.id !== tabId)
  s.sessionTabsRef.current = remaining
  s.setSessionTabs(remaining)
  if (s.activeSessionTabIdRef.current !== tabId) {
    return
  }
  if (landing) {
    s.switchSessionTabRef?.current?.(landing)
  } else {
    s.selectedSessionTabIdRef.current = null
    s.activeSessionTabTypeRef.current = null
    s.activeSessionTabIdRef.current = null
    s.setActiveSessionTabId(null)
  }
}
