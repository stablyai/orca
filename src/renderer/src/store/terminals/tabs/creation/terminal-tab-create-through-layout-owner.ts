// Window draws immediately for synchronous callers; main records the same IDs before later pane commands. Main-created tabs retain main’s facts so window saves do not mutate them.

import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { afterLayoutFrame } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { expectTabRowFields } from '@/runtime/workspace-layout/intents/layout-owner-pane-intents'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { layoutFrameTerminalTab } from '@/runtime/workspace-layout/frames/layout-frame-terminal-panes'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { pickStoredFields } from '../../../../../../shared/workspace-layout/persistence/stored-record-fields'
import type { CommandOf } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { AppState } from '../../../types'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { isEmptyWorkspaceDefaultSurfacePending } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { hasRecordIndependentRenderableTab } from '../../../slices/tabs/tabs-reconciliation'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { otherThreadOrdinals } from './other-thread-ordinals'
import {
  askMainToStartWindowTab,
  createWindowTabInMain,
  tabStartRunsInMain,
  windowStartsWindowTab,
  windowTabStartsAtFirstConnect,
  windowTabStartsInMain
} from './window-tab-start-in-main'
import {
  askMainToStartPane,
  settlePaneStartOwner,
  startPaneAtFirstConnect
} from './pane-start-owner'

/** Use main’s creation facts while retaining fields it omitted, such as window-resolved WSL shell when launch named none. */
export function withMainTerminalFacts(tab: TerminalTab): TerminalTab {
  const main = layoutFrameTerminalTab(tab.worktreeId, tab.id)
  if (!main) {
    return tab
  }
  const terminal = main.terminal
  return {
    ...tab,
    createdAt: main.createdAt,
    ...(terminal?.defaultTitle
      ? { title: terminal.defaultTitle, defaultTitle: terminal.defaultTitle }
      : {}),
    ...(terminal
      ? pickStoredFields(terminal, [
          'shellOverride',
          'startupCwd',
          'forceHostRuntime',
          'launchAgent'
        ])
      : {})
  }
}

/** Creation facts carried by drawn-ahead `createTerminalTab` commands. */
export function terminalCreationFields(tab: TerminalTab) {
  return {
    defaultTitle: tab.defaultTitle ?? tab.title,
    ...mainFirstTerminalCreationFields(tab)
  }
}

/** Creation facts for main-first creates: omit `defaultTitle` so main assigns sequential ordinals. */
export function mainFirstTerminalCreationFields(tab: TerminalTab) {
  return {
    ...(tab.shellOverride ? { shellOverride: tab.shellOverride } : {}),
    ...(tab.startupCwd ? { startupCwd: tab.startupCwd } : {}),
    ...(tab.forceHostRuntime ? { forceHostRuntime: true } : {}),
    ...(tab.launchAgent ? { launchAgent: tab.launchAgent } : {})
  }
}

/** What the window's `createTab` just drew, as main's create command. */
export function terminalTabCreateCommand(
  state: AppState,
  tab: TerminalTab,
  afterTabId?: string
): CommandOf<'createTerminalTab'> & { tabId: string; leafId: string } {
  const root = state.terminalLayoutsByTabId[tab.id]?.root
  const entry = state.unifiedTabsByWorktree[tab.worktreeId]?.find(
    (candidate) => candidate.entityId === tab.id && candidate.contentType === 'terminal'
  )
  return {
    type: 'createTerminalTab',
    workspace: tab.worktreeId,
    tabId: tab.id,
    // createTab always lays out a single first pane.
    leafId: root?.type === 'leaf' ? root.leafId : '',
    // Main makes a split made with the tab along with it, and takes the group as a workspace's
    // first when it holds none.
    ...(entry
      ? {
          groupId: entry.groupId,
          ...newGroupSplitOf(state, tab.worktreeId, entry.groupId, entry.id)
        }
      : {}),
    ...(afterTabId ? { afterTabId } : {}),
    ...(entry?.viewMode ? { viewMode: entry.viewMode } : {}),
    ...(tab.quickCommandLabel?.trim() ? { quickCommandLabel: tab.quickCommandLabel.trim() } : {}),
    createdAt: entry?.createdAt ?? tab.createdAt,
    creation: terminalCreationFields(tab)
  }
}

/** Keep drawn tab pending until main answers; refusal closes/stops it. Server-routed twins retain their window/partition copy. */
export function recordCreatedTerminalTabInLayoutOwner(
  state: AppState,
  command: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string },
  start?: { tab: TerminalTab; store: Parameters<typeof createWindowTabInMain>[0] }
): void {
  // Why: a tab main already holds is its own.
  if (layoutFrameTerminalTab(command.workspace, command.tabId)) {
    return
  }
  const { workspace, ...rest } = command
  // Main starts the first terminal once it holds the tab; until it answers the pane waits for it.
  const startsInMain =
    start !== undefined &&
    runtimeEnvironmentIdUnlessTwin(state, workspace) === null &&
    windowTabStartsInMain(state, start.tab)
  // Before the pane mounts: its connect waits for main's answer, so it never starts this itself.
  const startup = startsInMain ? state.pendingStartupByTabId[command.tabId] : undefined
  const atFirstConnect = startsInMain && windowTabStartsAtFirstConnect(state, start.tab)
  if (startsInMain) {
    askMainToStartWindowTab(workspace, command.tabId, command.leafId, startup)
  }
  const windowStarts = (): void => {
    if (start && startsInMain) {
      windowStartsWindowTab(start.tab, command.leafId, startup)
    }
  }
  const sent = sendLayoutApply(state, workspace, rest, {
    // Main settled who starts it in the same call that wrote the tab, or wrote it unstarted.
    apply: () => atFirstConnect && startPaneAtFirstConnect(`${command.tabId}:${command.leafId}`),
    // Main's frame shows the tab: release its holds then, not after main's disk write.
    framed: {
      shows: () => layoutFrameTerminalTab(command.workspace, command.tabId) !== undefined,
      act: () => {}
    },
    // A paired server may hold it: the pane starts its own terminal, as today.
    asToday: windowStarts,
    // Main refused the tab: it closes, so nobody starts it; its close drops the pane's latch.
    refused: () => state.closeTab(command.tabId, { reason: 'cleanup' }),
    drawn: true,
    ...(start && startsInMain && !atFirstConnect
      ? { call: () => createWindowTabInMain(start.store, start.tab, command, startup) }
      : {})
  })
  if (!sent) {
    windowStarts()
  }
}

/** Main atomically creates only in empty owned workspaces, preventing concurrent window/runtime duplicates. Frames/reopened snapshots carry window row fields; paired ownership or rolled-back writes use create fallback. */
export function createInitialTerminalThroughLayoutOwner(
  getState: () => AppState,
  worktreeId: string,
  create: () => void,
  onDeferred?: () => void
): boolean {
  const initial = getState()
  const executionHostId = initial.activeWorkspaceExecutionHostId
  if (runtimeEnvironmentIdUnlessTwin(initial, worktreeId) !== null) {
    return false
  }
  const tabId = createBrowserUuid()
  const leafId = createBrowserUuid()
  // Today's create, only while the workspace is still shown and still empty, as before the await.
  const createAsToday = (): void => {
    const state = getState()
    if (
      state.activeWorktreeId !== worktreeId ||
      state.activeWorkspaceExecutionHostId !== executionHostId ||
      findPendingWorktreeCreationId(
        state.pendingWorktreeCreations,
        worktreeId,
        executionHostId ?? undefined
      ) !== null
    ) {
      // Let the next activation or checkout completion retry the original workspace.
      onDeferred?.()
      return
    }
    if (
      state.tabsByWorktree[worktreeId]?.length ||
      isEmptyWorkspaceDefaultSurfacePending(worktreeId) ||
      hasRecordIndependentRenderableTab(state, worktreeId) ||
      hasStructuredAgentLaunchInWorktree(worktreeId)
    ) {
      return
    }
    // A chat may have opened while the host was answering the initial-terminal request.
    if (state.reconcileWorktreeTabModel(worktreeId).renderableTabCount !== 0) {
      return
    }
    create()
  }
  // Kept until the frame bringing main's tab takes it, even one an owed write holds back.
  const release = expectTabRowFields(tabId, ACTIVATION_ROW_FIELDS)
  // Main starts its first terminal; the pane's connect waits for that, then attaches. SSH and WSL
  // keep the window's start, which carries the user's act for a stopped distro.
  const paneKey = makePaneKey(tabId, leafId)
  const startsInMain = tabStartRunsInMain(getState(), { worktreeId }, undefined)
  if (startsInMain) {
    askMainToStartPane(paneKey)
  }
  const usedOrdinals = otherThreadOrdinals(getState(), worktreeId)
  const errText = (error: unknown): unknown => (error instanceof Error ? error.message : error)
  void callRuntimeRpc<RpcResultByMethod['layout.apply']>({ kind: 'local' }, 'layout.apply', {
    command: {
      type: 'createTerminalTab',
      workspace: worktreeId,
      tabId,
      leafId,
      initial: 'activation',
      ...(usedOrdinals.length > 0 ? { usedOrdinals } : {})
    }
  })
    .then(
      (reply) =>
        // After the frame with main's tab: the stream may end first, and the window draws it then.
        afterLayoutFrame(reply.frameSeq, () => {
          if (reply.ok && reply.result.tabId === tabId) {
            if (startsInMain) {
              startInitialTerminalInMain(getState(), worktreeId, tabId, paneKey)
            }
            return
          }
          // No tab id: main's copy already shows a tab here, which its frames bring.
          settlePaneStartOwner(paneKey, 'window')
          release()
          if (!reply.ok && reply.code === 'host_not_owned') {
            createAsToday()
          } else if (!reply.ok) {
            // A refusal created no tab. Retry through main on reactivation, never in this window.
            onDeferred?.()
            console.warn('[layout-owner] initial createTerminalTab refused:', reply.code)
          }
        }),
      (error: unknown) => {
        settlePaneStartOwner(paneKey, 'window')
        release()
        // Why as today: a thrown write is rolled back, so main holds no such tab.
        console.warn('[layout-owner] initial createTerminalTab failed:', errText(error))
        createAsToday()
      }
    )
    .catch((error: unknown) => {
      console.warn('[layout-owner] initial terminal create threw:', errText(error))
    })
  return true
}

/** Main's start of the tab it just wrote; a refusal shows on the pane, a twin's start stays the window's. */
function startInitialTerminalInMain(
  state: AppState,
  worktreeId: string,
  tabId: string,
  paneKey: string
): void {
  const sent = sendLayoutApply(
    state,
    worktreeId,
    { type: 'startPane', tabId, paneKey },
    {
      apply: () => settlePaneStartOwner(paneKey, 'main'),
      asToday: () => settlePaneStartOwner(paneKey, 'window'),
      refused: (code) => settlePaneStartOwner(paneKey, 'main', code)
    }
  )
  if (!sent) {
    settlePaneStartOwner(paneKey, 'window')
  }
}

/** The window's own mark on a first terminal: its spawn does not count as workspace activity. */
const ACTIVATION_ROW_FIELDS = { pendingActivationSpawn: true } as const
