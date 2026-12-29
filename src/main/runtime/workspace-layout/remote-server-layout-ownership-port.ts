// Ownership port helpers for pure-client paired servers: tab overview, labels, and server-ID command translation.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type {
  LayoutApplyReply,
  LayoutCommand,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  editorFileKey,
  editorTabFile
} from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { shownFileExecutionHostId } from '#shared/workspace-layout/editor-tabs/workspace-layout-tab-host'
import { serverTabIdOf } from '../../../shared/workspace-layout/published-layout/server-layout-ids'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import { peekBrowserClientHostId } from '../../browser/client-hosts/lifecycle/browser-client-host-id'
import type { WorkspaceTabOverviewEntry } from '../window-ownership/window-hidden-tabs-overview'
import type { GroupLayoutCommand } from '../window-ownership/window-group-commit'
import { tagUpstreamReplyFrameSeq } from '../terminal/surface/workspace-layout-stream-hydration'
import type { RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  isHiddenDesktopOnlyOverviewTab,
  remoteOverviewBrowserTitle
} from './remote-server-overlay-drafts'
import type { RemoteServerLayoutTransport } from './remote-server-layout-types'
import type { RemoteServerUpstreamSession } from './remote-server-upstream-session'
import { fileBaseName } from '../files/file-paths'

const APPLY_SEQ_WAIT_TIMEOUT_MS = 5_000

export function hasRemoteClientCapability(snapshot: RuntimeHostStatusSnapshot): boolean {
  if (snapshot.retired || snapshot.verification === 'blocked') {
    return false
  }
  const caps = snapshot.status?.capabilities
  return (
    Array.isArray(caps) &&
    caps.includes(LAYOUT_INTENTS_RUNTIME_CAPABILITY) &&
    caps.includes(LAYOUT_REMOTE_CLIENT_CAPABILITY)
  )
}

export function statusIdentityOf(snapshot: RuntimeHostStatusSnapshot): string {
  return `${snapshot.pairingRevision}:${snapshot.status?.runtimeId ?? ''}`
}

export function environmentIdOfHost(hostId: ExecutionHostId | null | undefined): string | null {
  const parsed = hostId ? parseExecutionHostId(hostId) : null
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

export const environmentIdOfWorkspace = (ws: WorkspaceIdentity): string | null =>
  environmentIdOfHost(getExecutionHostIdFromWorktreeHostIdentity(ws))

function publishedTabLabel(tab: PublishedTab, layout: PublishedWorkspaceLayout): string {
  const custom = tab.customTitle?.trim()
  if (custom) {
    return custom
  }
  if (tab.kind === 'terminal') {
    const liveTitle = tab.terminal?.panes.find((pane) => pane.liveTitle?.trim())?.liveTitle?.trim()
    return (
      tab.quickCommandLabel?.trim() ||
      tab.generatedTitle?.trim() ||
      liveTitle ||
      tab.terminal?.defaultTitle?.trim() ||
      'Terminal'
    )
  }
  if (tab.kind === 'browser') {
    return layout.browserTabs.find((entry) => entry.id === tab.entityId)?.label?.trim() || 'Browser'
  }
  if (tab.kind === 'agent-session' || tab.kind === 'simulator') {
    return tab.kind === 'agent-session' ? 'Chat' : 'Mobile Emulator'
  }
  const file = tab.editorView?.file ?? editorTabFile(layout, tab.entityId)
  const path = file?.relativePath || file?.filePath
  return path ? fileBaseName(path) : tab.kind === 'git-graph' ? 'Git Graph' : 'Editor'
}

export function remoteTabLabel(
  cache: RemoteServerLayoutCache,
  workspaceKey: string,
  desktopTabId: string
): string | null {
  const translated = cache.desktopLayout(workspaceKey)
  const tab = translated?.published.tabs.find((entry) => entry.id === desktopTabId)
  return translated && tab ? publishedTabLabel(tab, translated.published) : null
}

/** Build Cmd+J cross-window overview entries directly from desktop main's in-memory remote layout cache. */
export function buildRemoteWorkspaceTabOverview(
  ws: WorkspaceIdentity,
  cache: RemoteServerLayoutCache,
  desktopOverlay?: PureClientDesktopOverlay | null,
  ownHostClientId?: string | null
): WorkspaceTabOverviewEntry[] {
  const workspaceKey = getWorktreeIdFromHostIdentity(ws)
  const translated = cache.desktopLayout(workspaceKey)
  if (!translated) {
    return []
  }
  const { published } = translated
  const hostId: ExecutionHostId =
    getExecutionHostIdFromWorktreeHostIdentity(ws) ?? LOCAL_EXECUTION_HOST_ID
  const overlayDirtyPaths = new Set(
    (desktopOverlay?.openFilesWithDrafts?.[workspaceKey] ?? [])
      .filter((entry) => entry.dirtyDraftContent !== undefined)
      .map((entry) => entry.filePath)
  )
  const tabsById = new Map(published.tabs.map((tab) => [tab.id, tab]))
  const out: WorkspaceTabOverviewEntry[] = []
  for (const group of published.groups) {
    for (const tabId of group.tabIds) {
      const tab = tabsById.get(tabId)
      if (!tab) {
        continue
      }
      const file = tab.editorView?.file ?? editorTabFile(published, tab.entityId)
      const fileHostId = file && shownFileExecutionHostId(file, workspaceKey, hostId)
      const browserTab =
        tab.kind === 'browser'
          ? published.browserTabs.find((entry) => entry.id === tab.entityId)
          : undefined
      if (isHiddenDesktopOnlyOverviewTab(published, browserTab, desktopOverlay, ownHostClientId)) {
        continue
      }
      let isDirty: boolean | undefined
      if (tab.kind === 'editor') {
        if (tab.editorView?.view.mode === 'markdown-preview') {
          isDirty = false
        } else if (file?.filePath) {
          const hasDraft =
            overlayDirtyPaths.has(file.filePath) ||
            published.editorDrafts?.[editorFileKey(file)]?.dirtyDraftContent !== undefined ||
            published.editorDrafts?.[editorFileKey({ filePath: file.filePath })]
              ?.dirtyDraftContent !== undefined
          isDirty = hasDraft ? true : desktopOverlay !== undefined ? false : undefined
        }
      }
      out.push({
        hostId,
        workspaceKey,
        tabId: tab.id,
        entityId: tab.entityId,
        groupId: group.id,
        contentType: tab.kind,
        title: remoteOverviewBrowserTitle(
          tab,
          browserTab,
          desktopOverlay,
          publishedTabLabel(tab, published)
        ),
        ...(file?.relativePath ? { secondaryText: file.relativePath } : {}),
        ...(file?.filePath ? { filePath: file.filePath } : {}),
        ...(fileHostId ? { fileHostId } : {}),
        ...(browserTab ? { pageId: browserTab.pageIds?.[0] ?? tab.entityId } : {}),
        ...(tab.agentSessionAgent ? { agentSessionAgent: tab.agentSessionAgent } : {}),
        ...(isDirty !== undefined ? { isDirty } : {}),
        createdAt: tab.createdAt
      })
    }
  }
  return out
}

export function readRemoteWorkspaceTabOverview(
  ws: WorkspaceIdentity,
  session: RemoteServerUpstreamSession | undefined,
  readOverlay: (environmentId: string) => PureClientDesktopOverlay | null,
  ownHostClientId: string | null = peekBrowserClientHostId()
): WorkspaceTabOverviewEntry[] {
  return session
    ? buildRemoteWorkspaceTabOverview(
        ws,
        session.cache,
        readOverlay(session.environmentId),
        ownHostClientId
      )
    : []
}

/** Translate desktop-ID group-transfer commands issued by windowOwnership into paired-server IDs. */
function translateOwnershipCommandForServer(
  cache: RemoteServerLayoutCache,
  ws: WorkspaceIdentity,
  desktopCommand: GroupLayoutCommand
): LayoutCommand | null {
  // The server knows its workspace by the bare key.
  const key = getWorktreeIdFromHostIdentity(ws)
  const command = { ...desktopCommand, workspace: key }
  const mapTab = (desktopTabId: string): string =>
    cache.serverTabId(key, desktopTabId) ?? serverTabIdOf(desktopTabId)
  if (command.type === 'splitGroup') {
    return { ...command, tabId: mapTab(command.tabId) }
  }
  if (command.type === 'moveTab') {
    return {
      ...command,
      tabId: mapTab(command.tabId),
      ...(command.afterTabId ? { afterTabId: mapTab(command.afterTabId) } : {})
    }
  }
  if (command.type === 'moveTabs') {
    return {
      ...command,
      moves: command.moves.map((move) => ({
        ...move,
        tabId: mapTab(move.tabId),
        ...(move.afterTabId ? { afterTabId: mapTab(move.afterTabId) } : {})
      }))
    }
  }
  if (command.type === 'closeTabs') {
    return { ...command, tabIds: command.tabIds.map(mapTab) }
  }
  if (
    command.type === 'createEmptyGroup' ||
    command.type === 'closeEmptyGroup' ||
    command.type === 'setGroupRatios'
  ) {
    return command
  }
  return null
}

export function translateServerResultForDesktop(
  cache: RemoteServerLayoutCache,
  workspaceKey: string,
  result: LayoutCommandResult
): LayoutCommandResult {
  return result.tabId === undefined
    ? result
    : { ...result, tabId: cache.desktopTabId(workspaceKey, result.tabId) }
}

/** Run an ownership-port group command on the server while holding fanout until commit() updates window shares. */
export async function applyRemoteOwnershipCommand(
  session: RemoteServerUpstreamSession,
  transport: RemoteServerLayoutTransport,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand,
  commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean
): Promise<LayoutApplyReply> {
  const serverCommand = translateOwnershipCommandForServer(session.cache, ws, command)
  if (!serverCommand) {
    return { ok: false, code: 'workspace_not_found' }
  }
  const workspaceKey = getWorktreeIdFromHostIdentity(ws)
  const releaseHold = session.fanout.holdWorkspace(workspaceKey)
  let holdReleased = false
  try {
    // Ownership commits persist desktop window claims after reply, so the server must save first.
    const reply = await transport.applyLayout(session.environmentId, serverCommand, {
      durable: true
    })
    if (!reply) {
      return { ok: false, code: 'group_set_changed' }
    }
    if (!reply.ok) {
      return reply
    }
    if (reply.frameSeq !== undefined) {
      const reached = await session.waitForSeq(reply.frameSeq, APPLY_SEQ_WAIT_TIMEOUT_MS)
      if (!reached) {
        return { ok: false, code: 'group_set_changed' }
      }
    }
    const desktopResult = translateServerResultForDesktop(session.cache, workspaceKey, reply.result)
    const updatedLayout = session.cache.desktopLayout(workspaceKey)?.layout
    if (commit(desktopResult, updatedLayout)) {
      holdReleased = true
      releaseHold(false)
      session.fanout.publishOwnerChange([ws])
      return tagUpstreamReplyFrameSeq({ ...reply, result: desktopResult })
    }
    return { ok: false, code: 'group_set_changed' }
  } finally {
    if (!holdReleased) {
      releaseHold(true)
    }
  }
}

/** Forward an ownership-validated group command directly to a pure-client paired server. */
export async function applyRemoteDirectCommand(
  session: RemoteServerUpstreamSession,
  transport: RemoteServerLayoutTransport,
  ws: WorkspaceIdentity,
  command: GroupLayoutCommand
): Promise<LayoutApplyReply> {
  const serverCommand = translateOwnershipCommandForServer(session.cache, ws, command)
  if (!serverCommand) {
    return { ok: false, code: 'workspace_not_found' }
  }
  const reply = await transport.applyLayout(session.environmentId, serverCommand)
  if (!reply || !reply.ok) {
    return reply ?? { ok: false, code: 'group_set_changed' }
  }
  const { workspace } = serverCommand
  const result = translateServerResultForDesktop(session.cache, workspace, reply.result)
  return tagUpstreamReplyFrameSeq({ ...reply, result })
}
