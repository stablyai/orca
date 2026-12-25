// Translate server layout IDs into existing mirror IDs without remount; layout.apply uses the inverse rules.
// layout.remoteClient.v1 frames supply terminalHandle directly.

import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { withoutOtherDesktopsOwnTabs } from '../frames/other-desktop-browser-tabs'
import { withoutWslMovedChatCopies } from './wsl-moved-host-chat-copies'
import { createServerHandleWaits } from './server-handle-wait'
import {
  filterUnknownServerTabKinds,
  serverLayoutForDesktop,
  serverTabIdOf
} from '../../../../../shared/workspace-layout/published-layout/server-layout-ids'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout,
  type IndexedLayoutRecords,
  type WorkspaceLayoutRecordChange
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type {
  WorkspaceLayoutChangeFrame,
  WorkspaceLayoutRecordsFrame
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

export { serverTabIdOf }

/** One server stream's frames under desktop ids, and the changes a new terminal handle makes. */
export type ServerLayoutFrameTranslator = {
  translate: (frame: WorkspaceLayoutChangeFrame) => WorkspaceLayoutChangeFrame
  /** A records frame binding the panes whose handle session.tabs changed; null when none did. */
  rebind: (key: string) => WorkspaceLayoutRecordsFrame | null
  /** The workspaces the server's stream holds now. */
  keys: () => string[]
  /** A desktop tab id as this server's latest frames name it; null when they hold no such tab. */
  serverTabId: (key: string, desktopTabId: string) => string | null
  /** A server tab id under desktop ids; unchanged when the frames hold no such tab. */
  desktopTabId: (key: string, serverTabId: string) => string
  /** A workspace as the server publishes it, under the server's ids. */
  serverLayout: (key: string) => PublishedWorkspaceLayout | undefined
  /** When the earliest handle wait runs out, so the caller can rebind then; null when nothing waits. */
  handleWaitDeadline: () => number | null
  /** Marks workspaces whose latest whole layout has been flushed into the store. */
  markHydrated: (keys: readonly string[]) => void
  /** Files whose tab came since the last flush, also one drawn as a tab already there; null before the first. */
  arrivingFiles: (key: string) => readonly string[] | null
}

/** Retain server workspace copies and re-diff under desktop IDs; group/tab references depend on records a single delta may omit. */
export function createServerLayoutFrameTranslator(
  environmentId: string,
  now: () => number = Date.now,
  /** Chats this computer keeps for projects it moved to the server, whose tabs there are dead. */
  localChatIds: () => ReadonlySet<string> = () => new Set()
): ServerLayoutFrameTranslator {
  const server = new Map<string, PublishedWorkspaceLayout>()
  const handleWaits = createServerHandleWaits(now)
  /** The server's copy without the tabs this desktop never draws, which `desktop` maps one to one. */
  const shown = new Map<string, PublishedWorkspaceLayout>()
  const desktop = new Map<string, Translated>()
  const hydrated = new Set<string>()
  /** Outlives a reopened stream's snapshot, which brings no tab by repeating it. */
  const flushedTabIds = new Map<string, ReadonlySet<string>>()
  /** The last server frame's stream identity, which a desktop-made frame repeats. */
  let position = { epoch: '', seq: 0 }

  const warnedUnknownKinds = new Set<string>()
  const show = (key: string, layout: PublishedWorkspaceLayout): Translated => {
    const ownTabs = withoutOtherDesktopsOwnTabs(layout, readBrowserClientHostId())
    const { layout: drawn, droppedKinds } = filterUnknownServerTabKinds(
      withoutWslMovedChatCopies(ownTabs, localChatIds())
    )
    for (const kind of droppedKinds) {
      const warnKey = `${key}\0${kind}`
      if (!warnedUnknownKinds.has(warnKey)) {
        warnedUnknownKinds.add(warnKey)
        console.warn(
          `[server-layout-frames] dropping unknown tab kind "${kind}" from ${environmentId} workspace ${key}`
        )
      }
    }
    const wait = handleWaits.begin(key)
    const translated = serverLayoutForDesktop(drawn, environmentId, wait.awaitsHandle)
    wait.end()
    const entry = { layout: translated, index: indexPublishedLayout(translated) }
    server.set(key, layout)
    shown.set(key, drawn)
    desktop.set(key, entry)
    return entry
  }
  const drop = (key: string): void => {
    handleWaits.forget(key)
    server.delete(key)
    shown.delete(key)
    desktop.delete(key)
    hydrated.delete(key)
    flushedTabIds.delete(key)
  }
  const changeTo = (
    key: string,
    layout: PublishedWorkspaceLayout
  ): WorkspaceLayoutRecordChange[] => {
    const before = desktop.get(key)
    const after = show(key, layout)
    const diff = diffPublishedLayouts(key, before?.index ?? null, after.index, after.layout)
    return diff ? [diff] : []
  }

  const recordChange = (change: WorkspaceLayoutRecordChange): WorkspaceLayoutRecordChange[] => {
    if (change.change === 'removed') {
      drop(change.key)
      return [change]
    }
    if (change.change === 'layout') {
      hydrated.delete(change.key)
      return [{ ...change, layout: show(change.key, change.layout).layout }]
    }
    // Strip one-shot hydration once flushed, or a file closed and reopened shows its old text; before flush, keep it even across workspace deltas.
    const prev = server.get(change.key)
    const isHydrated = hydrated.has(change.key)
    const hasHydration = Boolean(
      prev?.browserTabStates ||
      prev?.browserPagesByWorkspace ||
      prev?.browserAnnotationsByPageId ||
      prev?.editorDrafts
    )
    const base =
      prev && isHydrated && hasHydration
        ? (({
            browserTabStates: _s,
            browserPagesByWorkspace: _p,
            browserAnnotationsByPageId: _a,
            editorDrafts: _d,
            ...rest
          }) => rest)(prev)
        : prev
    // Throws for a change that does not fit: the stream then resubscribes for a snapshot.
    const applied = applyWorkspaceLayoutRecordChange(base, change)!
    const next =
      !isHydrated && hasHydration
        ? {
            ...applied,
            ...(!applied.browserTabStates && prev?.browserTabStates
              ? { browserTabStates: prev.browserTabStates }
              : {}),
            ...(!applied.browserPagesByWorkspace && prev?.browserPagesByWorkspace
              ? { browserPagesByWorkspace: prev.browserPagesByWorkspace }
              : {}),
            ...(!applied.browserAnnotationsByPageId && prev?.browserAnnotationsByPageId
              ? { browserAnnotationsByPageId: prev.browserAnnotationsByPageId }
              : {})
          }
        : applied
    return changeTo(change.key, next)
  }

  return {
    translate: (frame) => {
      switch (frame.type) {
        case 'snapshot':
          handleWaits.clear()
          server.clear()
          shown.clear()
          desktop.clear()
          hydrated.clear()
          position = { epoch: frame.epoch ?? '', seq: frame.seq ?? 0 }
          for (const key of flushedTabIds.keys()) {
            if (!frame.workspaces.some((workspace) => workspace.key === key)) {
              flushedTabIds.delete(key)
            }
          }
          return {
            ...frame,
            workspaces: frame.workspaces.map(({ key, layout }) => ({
              key,
              layout: show(key, layout).layout
            }))
          }
        case 'workspace':
          hydrated.delete(frame.key)
          return { ...frame, layout: show(frame.key, frame.layout).layout }
        case 'removed':
          drop(frame.key)
          return frame
        case 'records':
          position = { epoch: frame.epoch, seq: frame.seq }
          return { ...frame, workspaces: frame.workspaces.flatMap(recordChange) }
      }
    },
    keys: () => [...server.keys()],
    // Both copies list the same tabs in the same order (serverLayoutForDesktop maps one to one).
    serverTabId: (key, desktopTabId) => {
      const index = desktop.get(key)?.layout.tabs.findIndex((tab) => tab.id === desktopTabId) ?? -1
      return index < 0 ? null : (shown.get(key)?.tabs[index]?.id ?? null)
    },
    desktopTabId: (key, serverTabId) => {
      const index = shown.get(key)?.tabs.findIndex((tab) => tab.id === serverTabId) ?? -1
      return index < 0 ? serverTabId : (desktop.get(key)?.layout.tabs[index]?.id ?? serverTabId)
    },
    serverLayout: (key) => server.get(key),
    handleWaitDeadline: handleWaits.deadline,
    markHydrated: (keys) => {
      for (const key of keys) {
        const layout = desktop.get(key)?.layout
        if (layout) {
          hydrated.add(key)
          flushedTabIds.set(key, new Set(layout.tabs.map((tab) => tab.id)))
        }
      }
    },
    arrivingFiles: (key) => {
      const flushed = flushedTabIds.get(key)
      return flushed
        ? (desktop.get(key)?.layout.tabs ?? []).flatMap((tab) =>
            flushed.has(tab.id) ? [] : [tab.entityId]
          )
        : null
    },
    rebind: (key) => {
      const layout = server.get(key)
      const workspaces = layout ? changeTo(key, layout) : []
      return workspaces.length > 0 ? { type: 'records', ...position, workspaces } : null
    }
  }
}

type Translated = { layout: PublishedWorkspaceLayout; index: IndexedLayoutRecords | null }
