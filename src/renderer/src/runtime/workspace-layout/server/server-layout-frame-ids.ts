// Translate server layout IDs into existing mirror IDs without remount; layout.apply uses the inverse rules. Frames lack handles, so bind each (host tab, leaf) from session.tabs.

import { oracleFlakeLog } from '../../../../../shared/temp-oracle-flake-log'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { withoutOtherDesktopsOwnTabs } from '../frames/other-desktop-browser-tabs'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { createServerHandleWaits, type AwaitsServerHandle } from './server-handle-wait'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { TabContentType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'
import { reownedDiffEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import {
  desktopEditorEntityId,
  desktopEditorFile,
  desktopEditorViewFile,
  serverEditorEntityId,
  serverEditorViewFile
} from './server-layout-editor-ids'
import type {
  PublishedPane,
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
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

/** Which tab ids a kind changes: a terminal's take the mirror's surface prefix, others keep theirs. */
const TAB_ID_RULES: Record<TabContentType, 'terminal' | 'kept'> = {
  terminal: 'terminal',
  editor: 'kept',
  diff: 'kept',
  'conflict-review': 'kept',
  'check-details': 'kept',
  'git-graph': 'kept',
  'agent-session': 'kept',
  browser: 'kept',
  simulator: 'kept',
  room: 'kept'
}

function isKnownTabKind(kind: string): kind is TabContentType {
  return Object.hasOwn(TAB_ID_RULES, kind)
}

function tabIdRule(kind: string): 'terminal' | 'kept' {
  const rule = isKnownTabKind(kind) ? TAB_ID_RULES[kind] : undefined
  if (!rule) {
    // A newer server's tab kind: drawing it under raw ids would mix two id spaces.
    throw new Error(`server layout: unknown tab kind ${kind}`)
  }
  return rule
}

/** The handle session.tabs gives a server terminal tab's pane; null while it has none. */
export type ServerTerminalHandleOf = (hostTabId: string, leafId: string) => string | null

function desktopPane(
  pane: PublishedPane,
  hostTabId: string,
  environmentId: string,
  handleOf: ServerTerminalHandleOf,
  awaitsHandle: AwaitsServerHandle
): PublishedPane {
  const { ptyId, ptyGeneration, ...rest } = pane
  if (!ptyId) {
    return rest
  }
  const handle = handleOf(hostTabId, pane.leafId)
  // TEMP(oracle-flake)
  oracleFlakeLog({
    k: handle ? 'handle' : 'await',
    hostTabId,
    leaf: pane.leafId,
    status: rest.status
  })
  // Why starting: the server's terminal exists, so the pane waits for its handle (holding typed keys) instead of
  // creating one. The server's own status (a sleeping pane whose terminal died) wins: it says how the pane starts.
  // The wait is bounded so a terminal that died without a status cannot hold the pane forever.
  if (handle) {
    return {
      ...rest,
      ptyId: toRemoteRuntimePtyId(handle, environmentId),
      ...(ptyGeneration !== undefined ? { ptyGeneration } : {})
    }
  }
  return awaitsHandle(hostTabId, pane.leafId) ? { status: 'starting', ...rest } : rest
}

function desktopTab(
  tab: PublishedTab,
  layout: PublishedWorkspaceLayout,
  host: ExecutionHostId,
  environmentId: string,
  handleOf: ServerTerminalHandleOf,
  awaitsHandle: AwaitsServerHandle
): PublishedTab {
  const terminal = tabIdRule(tab.kind) === 'terminal'
  return {
    ...tab,
    // The mirror names a terminal tab by its terminal's id alone, tab-bar entry included.
    id: terminal ? toWebTerminalSurfaceTabId(tab.entityId) : tab.id,
    entityId: terminal
      ? toWebTerminalSurfaceTabId(tab.entityId)
      : tab.kind === 'editor'
        ? desktopEditorEntityId(tab.entityId, layout, environmentId)
        : tab.kind === 'diff'
          ? reownedDiffEditorFileId(tab.entityId, layout.worktreeId, environmentId)
          : tab.entityId,
    executionHostId: host,
    ...(tab.editorView
      ? {
          editorView: {
            ...tab.editorView,
            file: desktopEditorViewFile(tab.editorView.file, environmentId)
          }
        }
      : {}),
    ...(tab.terminal
      ? {
          terminal: {
            ...tab.terminal,
            panes: tab.terminal.panes.map((pane) =>
              desktopPane(pane, tab.entityId, environmentId, handleOf, awaitsHandle)
            )
          }
        }
      : {})
  }
}

/** One workspace of a server's frames under this desktop's ids. */
export function serverLayoutForDesktop(
  layout: PublishedWorkspaceLayout,
  environmentId: string,
  handleOf: ServerTerminalHandleOf,
  awaitsHandle: AwaitsServerHandle = () => true
): PublishedWorkspaceLayout {
  const host = toRuntimeExecutionHostId(environmentId)
  const terminalEntityByTabId = new Map(
    layout.tabs
      .filter((tab) => tabIdRule(tab.kind) === 'terminal')
      .map((tab) => [tab.id, tab.entityId])
  )
  const tabId = (id: string) => {
    const entityId = terminalEntityByTabId.get(id)
    return entityId === undefined ? id : toWebTerminalSurfaceTabId(entityId)
  }
  return {
    ...layout,
    groups: layout.groups.map((group) => ({ ...group, tabIds: group.tabIds.map(tabId) })),
    tabs: layout.tabs.map((tab) =>
      desktopTab(tab, layout, host, environmentId, handleOf, awaitsHandle)
    ),
    editorFiles: layout.editorFiles.map((file) => desktopEditorFile(file, environmentId)),
    browserTabs: layout.browserTabs
  }
}

/** A desktop tab id as the server knows it. */
export function serverTabIdOf(desktopTabId: string): string {
  return isWebTerminalSurfaceTabId(desktopTabId) ? toHostSessionTabId(desktopTabId) : desktopTabId
}

/** Inverse desktop-to-server layout mapping; path-named editors return as server-owned file IDs. Clear pane handles: desktop binds them, server never accepts them. */
export function desktopLayoutForServer(layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout {
  return {
    ...layout,
    groups: layout.groups.map((group) => ({ ...group, tabIds: group.tabIds.map(serverTabIdOf) })),
    tabs: layout.tabs.map((tab) => {
      tabIdRule(tab.kind)
      return {
        ...tab,
        id: serverTabIdOf(tab.id),
        entityId:
          tab.kind === 'editor'
            ? serverEditorEntityId(tab.entityId, layout)
            : tab.kind === 'diff'
              ? reownedDiffEditorFileId(tab.entityId, layout.worktreeId, undefined)
              : serverTabIdOf(tab.entityId),
        ...(tab.editorView
          ? { editorView: { ...tab.editorView, file: serverEditorViewFile(tab.editorView.file) } }
          : {}),
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        ...(tab.terminal
          ? {
              terminal: {
                ...tab.terminal,
                panes: tab.terminal.panes.map(
                  ({ ptyId: _handle, ptyGeneration: _g, ...pane }) => pane
                )
              }
            }
          : {})
      }
    }),
    editorFiles: layout.editorFiles.map(({ runtimeEnvironmentId: _env, ...file }) => file)
  }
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
  now: () => number = Date.now
): ServerLayoutFrameTranslator {
  const server = new Map<string, PublishedWorkspaceLayout>()
  const handleWaits = createServerHandleWaits(now)
  /** The server's copy without the tabs this desktop never draws, which `desktop` maps one to one. */
  const shown = new Map<string, PublishedWorkspaceLayout>()
  const desktop = new Map<string, Translated>()
  /** The last server frame's stream identity, which a desktop-made frame repeats. */
  let position = { epoch: '', seq: 0 }

  const show = (key: string, layout: PublishedWorkspaceLayout): Translated => {
    const drawn = withoutOtherDesktopsOwnTabs(layout, readBrowserClientHostId())
    const wait = handleWaits.begin(key)
    const translated = serverLayoutForDesktop(
      drawn,
      environmentId,
      handleOf(layout.worktreeId),
      wait.awaitsHandle
    )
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
    handleWaitDeadline: handleWaits.deadline,
    rebind: (key) => {
      const layout = server.get(key)
      const workspaces = layout ? changeTo(key, layout) : []
      return workspaces.length > 0 ? { type: 'records', ...position, workspaces } : null
    }
  }
}

type Translated = { layout: PublishedWorkspaceLayout; index: IndexedLayoutRecords | null }
