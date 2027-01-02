// Store-free so store slices can send; `layout-owner-command` reads the store for other callers.
import {
  runtimeEnvironmentIdForWorkspaceOwner,
  runtimeEnvironmentIdUnlessTwin
} from '@/lib/workspace/ownership/resolve-owner'
import { callLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-call'
import { watchLayoutFrames } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { pairedFloatingChatIds } from '@/runtime/web-session-tabs-sync/identity/mirror-row-ownership'
import { translateLocalGroupRatios } from './layout-apply-group-ratios'
import { holdTabPaneTree } from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import { holdDrawnTabs } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import {
  drawnTabHolds,
  holdsPaneTree,
  releaseLayoutApplyHolds
} from '@/runtime/workspace-layout/commands/layout-apply-hold-release'
import {
  drawnGroupOrder,
  handleServerLayoutReply,
  serverLayoutApplyFor,
  serverMove
} from '@/runtime/workspace-layout/server/server-layout-apply'
import type { ServerMoveDrawnTabs } from '@/runtime/workspace-layout/server/server-layout-apply'
import {
  LOCAL_LAYOUT_APPLY_ORIGIN,
  type LayoutApplyOrigin
} from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { SplitRatioIntent } from '../../../../../shared/workspace-layout/tab-groups/split-ratio-intents'
import type { PaneSide } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { LayoutEditorFile } from '../../../../../shared/workspace-layout/workspace-layout-model'
import type { LayoutEditorView } from '../../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import type { EditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type {
  CommandOf,
  EditorFileRename,
  GroupSide,
  LayoutApplyReply,
  LayoutCommandResult,
  NewGroupSplit,
  TabTitle
} from '../../../../../shared/workspace-layout/workspace-layout-command-types'

/** What a window sends `layout.apply`; main mints any new id but one the window already drew. */
export type WindowLayoutCommand =
  | {
      type: 'splitPane'
      tabId: string
      leafId: string
      direction: 'vertical' | 'horizontal'
      /** A pane the window already split under its own id. */
      newLeafId?: string
    }
  | { type: 'closePane'; tabId: string; leafId: string; equalize?: boolean }
  | { type: 'renamePane'; tabId: string; leafId: string; title: string | null }
  | { type: 'equalizePanes'; tabId: string }
  | { type: 'movePane'; tabId: string; leafId: string; targetLeafId: string; side: PaneSide }
  | Omit<CommandOf<'movePaneToTab'>, 'workspace'>
  | { type: 'setPaneRatios'; tabId: string; ratios: SplitRatioIntent[] }
  | { type: 'setChatPane'; tabId: string; leafId: string | null }
  | {
      type: 'moveTab'
      tabId: string
      toGroupId: string
      index: number
      afterTabId?: string | null
      isPinned?: boolean
    }
  | Omit<CommandOf<'moveTabs'>, 'workspace'>
  | { type: 'splitGroup'; tabId: string; besideGroupId: string; direction: GroupSide }
  | { type: 'createEmptyGroup'; groupId: string; split: NewGroupSplit }
  | { type: 'closeEmptyGroup'; groupId: string }
  | { type: 'setGroupRatios'; ratios: SplitRatioIntent[] }
  | {
      type: 'closeTabs'
      tabIds: [string]
      recordClose?: 'user' | 'cleanup'
      closedPageUrl?: string
    }
  | ({ type: 'renameTab'; tabId: string } & TabTitle)
  | {
      type: 'setTabProps'
      tabId: string
      color?: string | null
      isPinned?: boolean
      viewMode?: 'terminal' | 'chat'
      clearLaunchAgent?: true
    }
  | {
      type: 'movePaneToNewTab'
      tabId: string
      leafId: string
      groupId: string
      index?: number
      windowDetach: { ptyId: string | null; startupCwd?: string }
    }
  | (Omit<CommandOf<'openBrowserTab'>, 'workspace' | 'tabId' | 'browserTabId' | 'pageId'> & {
      tabId: string
      browserTabId: string
      pageId: string
      profileId: string | null
      sessionPartition: string | null
    })
  | { type: 'openBrowserPage'; browserTabId: string; pageId: string }
  | { type: 'closeBrowserPage'; browserTabId: string; pageId: string }
  | Omit<CommandOf<'replaceTabContent'>, 'workspace'>
  | {
      type: 'setBrowserTabProfile'
      browserTabId: string
      profileId: string | null
      sessionPartition: string | null
    }
  | {
      type: 'openEditorTab'
      tabId: string
      fileId: string
      contentType: EditorTabContentType
      file?: LayoutEditorFile
      view?: LayoutEditorView
      groupId?: string
      index?: number
      preview?: true
      /** Editor tabs holding an unsaved draft: a preview among them is not replaced. */
      dirtyTabIds?: string[]
      /** Absent from a switch-on open: main stamps the tab's time. */
      createdAt?: number
      split?: NewGroupSplit
    }
  | {
      type: 'openAgentSessionTab'
      tabId: string
      sessionId: string
      agent: string
      groupId: string
      afterTabId?: string
      index?: number
      createdAt?: number
      split?: NewGroupSplit
    }
  | { type: 'promotePreviewTab'; tabId: string }
  | { type: 'clearEditorFileUntitled'; fileId: string }
  | {
      type: 'openRoomTab'
      tabId: string
      botGroupId: string
      groupId: string
      afterTabId?: string
      index?: number
      createdAt?: number
      split?: NewGroupSplit
    }
  | {
      type: 'openSimulatorTab'
      tabId: string
      groupId: string
      afterTabId?: string
      index?: number
      createdAt?: number
      split?: NewGroupSplit
    }
  | Omit<CommandOf<'moveTabToWorkspace'>, 'workspace'>
  | {
      type: 'renameEditorFiles'
      renames: EditorFileRename[]
      alsoIn?: { workspace: string; renames: EditorFileRename[] }[]
    }
  | {
      type: 'sleep'
      tabId: string
      paneKeys: string[]
      records: SleepingAgentSessionRecord[]
      /** Records how the panes' agents resume without stopping them (a live or quit capture). */
      recordOnly?: true
    }
  /** Main starts the pane if its terminal is not live; the window then attaches. */
  | { type: 'startPane'; tabId: string; paneKey: string; automatic?: true }
  /** Main stops the pane's terminal and starts it again; the window then attaches. */
  | { type: 'restartPane'; tabId: string; paneKey: string; launchAgent?: TuiAgent }
  | { type: 'wake'; tabId: string; paneKeys: [string] }
  /** Drops the panes' resume records without starting them. */
  | { type: 'wake'; tabId: string; paneKeys: string[]; recordOnly: true }
  | { type: 'setDefaultTabsApplied' }
  | (Omit<CommandOf<'createTerminalTab'>, 'workspace'> & { tabId: string; leafId: string })

/** `call_failed`: the call threw, and a thrown write is rolled back. */
export type WindowRefusalCode = Extract<LayoutApplyReply, { ok: false }>['code'] | 'call_failed'

export type LayoutApplyHandlers = {
  apply: (result: LayoutCommandResult, origin: LayoutApplyOrigin) => void
  /** Main refused, as a paired server may own the layout: the caller makes the change itself, or gives up. */
  asToday: () => void
  refused?: (code: WindowRefusalCode) => void
  /** A sleeping recipe VM or a host stopped idle refused the command unsent: `done(true)` sends it again, `done(false)` is `call_failed`. */
  awaitHost?: (
    environmentId: string,
    refusal: 'vm-asleep' | 'idle-stopped',
    done: (up: boolean) => void
  ) => void
  /** Main replied over RPC; its matching frame may still be awaited. */
  replied?: () => void
  /** The window already drew the change: frames keep its tabs as drawn until the answer is in. */
  drawn?: true
  /** The local call that applies it, when not `layout.apply` (a new tab main also starts). */
  call?: () => Promise<LayoutApplyReply>
  /** Main's frame shows the change: `act` runs then, releasing holds, instead of after main's disk write.
   *  Only for this window's own main; the reply still arrives after the write and must tolerate `act` having run. */
  framed?: { shows: () => boolean; act: () => void }
}

/** Null for a change only this window draws: to a paired computer's floating chat, or a move that
 *  passes only such chats. Any other move beside one is placed among main's own tabs. A move already
 *  drawn always goes: the drawn order cannot tell what main still has to change. */
function localMainCommand(
  state: Parameters<typeof sendLayoutApply>[0],
  worktreeId: string,
  command: WindowLayoutCommand,
  drawn?: true
): WindowLayoutCommand | null {
  const paired = pairedFloatingChatIds(state, worktreeId)
  const tabId =
    command.type === 'closeTabs' ? command.tabIds[0] : 'tabId' in command ? command.tabId : null
  if (tabId && paired.has(tabId)) {
    return null
  }
  if (command.type !== 'moveTab' || paired.size === 0) {
    return command
  }
  const order = drawnGroupOrder(state, worktreeId, command.toGroupId) ?? []
  const own = order.filter((id) => !paired.has(id))
  if (own.length === order.length) {
    return command
  }
  const serverTabId = (id: string) => (paired.has(id) ? null : id)
  const move = serverMove(command, command.tabId, { serverTabId }, order)
  const passesOnlyPaired = own[move.index] === command.tabId && command.isPinned === undefined
  return passesOnlyPaired && !drawn ? null : move
}

/** Main applies first; apply shows its result after the matching frame. Only possible paired-server ownership permits asToday (#18202); other refusals/thrown calls log and retain main’s drawing because window saves no longer persist changes. Frame-drawn paired workspaces route SERVER_ROUTED_LAYOUT_COMMANDS to their own main; other cases return false for existing caller behavior. */
export function sendLayoutApply(
  state: Parameters<typeof runtimeEnvironmentIdUnlessTwin>[0] & ServerMoveDrawnTabs,
  worktreeId: string,
  command: WindowLayoutCommand,
  handlers: LayoutApplyHandlers
): boolean {
  // Use mirror ownership, never server focus: hostless rows are local. Twins retain local-main handling rather than choosing either host, matching terminal creation.
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  // A paired server's workspace: its main takes the intent when its frames draw the workspace.
  const server = environmentId
    ? serverLayoutApplyFor(environmentId, worktreeId, command, state)
    : null
  const sent = environmentId
    ? server?.command
    : localMainCommand(state, worktreeId, command, handlers.drawn)
  if (!sent) {
    return false
  }
  const hold =
    holdsPaneTree(command.type) && 'tabId' in command ? holdTabPaneTree(command.tabId) : null
  const tabHolds = handlers.drawn ? drawnTabHolds(worktreeId, command) : []
  const tabHold = tabHolds.length > 0 ? holdDrawnTabs(tabHolds) : null
  const { replied, release } = releaseLayoutApplyHolds(command.type, [hold, tabHold])
  const target: RuntimeClientTarget = server
    ? server.desktopMainWorkspace
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: server.route.environmentId }
    : { kind: 'local' }
  const { framed } = handlers
  const stopWatching =
    framed && !server
      ? watchLayoutFrames(() => {
          if (!framed.shows()) {
            return false
          }
          release()
          framed.act()
          return true
        })
      : null
  const answer = (reply: LayoutApplyReply | null): void => {
    stopWatching?.()
    try {
      if (server) {
        handleServerLayoutReply(server, command.type, reply, handlers)
      } else if (reply) {
        handleReply(state, worktreeId, command, reply, handlers)
      } else {
        handlers.refused?.('call_failed')
      }
    } finally {
      release()
    }
  }
  callLayoutApply(
    target,
    server?.desktopMainWorkspace ?? worktreeId,
    server ? sent : translateLocalGroupRatios(worktreeId, sent),
    answer,
    () => {
      replied()
      handlers.replied?.()
    },
    server ? undefined : handlers.call,
    server?.route.environmentId,
    handlers.awaitHost
  )
  return true
}

/**
 * Sends one intent to a paired server's main, never this window's: a workspace's editor tabs
 * handed over before that server's frames draw it.
 */
export function sendToServerMain(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand,
  answer: (reply: LayoutApplyReply | null) => void
): void {
  callLayoutApply({ kind: 'environment', environmentId }, worktreeId, command, answer)
}

function handleReply(
  state: Parameters<typeof runtimeEnvironmentIdUnlessTwin>[0],
  worktreeId: string,
  command: WindowLayoutCommand,
  reply: LayoutApplyReply,
  handlers: LayoutApplyHandlers
): void {
  if (reply.ok) {
    handlers.apply(reply.result, LOCAL_LAYOUT_APPLY_ORIGIN)
  } else if (refusalActsAsToday(state, worktreeId, reply.code)) {
    handlers.asToday()
  } else {
    console.warn(`[layout-owner] ${command.type} refused:`, reply.code)
    handlers.refused?.(reply.code)
  }
}

/** A refusal handed to `asToday` instead of `refused`: a twin's, which main may route to a paired server, whose
 *  layout the window still mirrors. */
export function refusalActsAsToday(
  state: Parameters<typeof runtimeEnvironmentIdUnlessTwin>[0],
  worktreeId: string,
  code: WindowRefusalCode
): boolean {
  return (
    code === 'host_not_owned' &&
    runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId }).kind !== 'resolved'
  )
}

const keepWindowCopy = (): void => {}

/** Records a change the window already made: drawn as the window made it until main answers. */
export function recordLayoutApply(
  state: Parameters<typeof sendLayoutApply>[0],
  worktreeId: string,
  command: WindowLayoutCommand,
  apply: LayoutApplyHandlers['apply'] = keepWindowCopy
): void {
  sendLayoutApply(state, worktreeId, command, {
    apply,
    asToday: keepWindowCopy,
    drawn: true
  })
}
