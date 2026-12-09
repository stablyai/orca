// Translate server layout IDs into existing mirror IDs without remount; layout.apply uses the inverse rules.
// layout.remoteClient.v1 frames supply terminalHandle directly; older servers bind each (host tab, leaf) from session.tabs.

import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { withoutOtherDesktopsOwnTabs } from '../frames/other-desktop-browser-tabs'
import { createServerHandleWaits } from './server-handle-wait'
import {
  desktopLayoutForServer,
  serverLayoutForDesktop,
  serverTabIdOf,
  type ServerTerminalHandleOf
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

export {
  desktopLayoutForServer,
  serverLayoutForDesktop,
  serverTabIdOf,
  type ServerTerminalHandleOf
}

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
}

/** Retain server workspace copies and re-diff under desktop IDs; group/tab references depend on records a single delta may omit. */
export function createServerLayoutFrameTranslator(
  environmentId: string,
  handleOf: (worktreeId: string) => ServerTerminalHandleOf,
  now: () => number = Date.now,
  options?: { readonly usesFrameHandles?: boolean }
): ServerLayoutFrameTranslator {
  const usesFrameHandles = options?.usesFrameHandles === true
  const server = new Map<string, PublishedWorkspaceLayout>()
  const handleWaits = createServerHandleWaits(now)
  /** The server's copy without the tabs this desktop never draws, which `desktop` maps one to one. */
  const shown = new Map<string, PublishedWorkspaceLayout>()
  const desktop = new Map<string, Translated>()
  /** The last server frame's stream identity, which a desktop-made frame repeats. */
  let position = { epoch: '', seq: 0 }

  const show = (key: string, layout: PublishedWorkspaceLayout): Translated => {
    const drawn = withoutOtherDesktopsOwnTabs(layout, readBrowserClientHostId())
    const wait = usesFrameHandles ? null : handleWaits.begin(key)
    const translated = serverLayoutForDesktop(
      drawn,
      environmentId,
      handleOf(layout.worktreeId),
      wait ? wait.awaitsHandle : () => false,
      usesFrameHandles
    )
    wait?.end()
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
      return [{ ...change, layout: show(change.key, change.layout).layout }]
    }
    // Throws for a change that does not fit: the stream then resubscribes for a snapshot.
    return changeTo(change.key, applyWorkspaceLayoutRecordChange(server.get(change.key), change)!)
  }

  return {
    translate: (frame) => {
      switch (frame.type) {
        case 'snapshot':
          handleWaits.clear()
          server.clear()
          shown.clear()
          desktop.clear()
          position = { epoch: frame.epoch ?? '', seq: frame.seq ?? 0 }
          return {
            ...frame,
            workspaces: frame.workspaces.map(({ key, layout }) => ({
              key,
              layout: show(key, layout).layout
            }))
          }
        case 'workspace':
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
    handleWaitDeadline: usesFrameHandles ? () => null : handleWaits.deadline,
    rebind: (key) => {
      const layout = server.get(key)
      const workspaces = layout ? changeTo(key, layout) : []
      return workspaces.length > 0 ? { type: 'records', ...position, workspaces } : null
    }
  }
}

type Translated = { layout: PublishedWorkspaceLayout; index: IndexedLayoutRecords | null }
