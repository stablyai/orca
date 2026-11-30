// Switch-on layout.apply command dispatcher; dynamically loaded via renderer-layout-owner-bundle.
import {
  runtimeEnvironmentIdForWorkspaceOwner,
  runtimeEnvironmentIdUnlessTwin
} from '@/lib/workspace/ownership/resolve-owner'
import { callLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-call'
import { watchLayoutFrames } from '@/runtime/workspace-layout/frames/layout-frame-position'
import { holdTabPaneTree } from '@/runtime/workspace-layout/intents/layout-owner-pane-tree-holds'
import { holdDrawnTabs } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import {
  drawnTabHolds,
  holdsPaneTree,
  releaseLayoutApplyHolds
} from '@/runtime/workspace-layout/commands/layout-apply-hold-release'
import {
  handleServerLayoutReply,
  serverLayoutApplyFor,
  type ServerMoveDrawnTabs
} from '@/runtime/workspace-layout/server/server-layout-apply'
import { LOCAL_LAYOUT_APPLY_ORIGIN } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutApplyHandlers,
  WindowLayoutCommand,
  WindowRefusalCode
} from './layout-apply-send'

/** A refusal the window answers as today: a twin's, which main may route to a paired server, whose
 *  layout the window still mirrors. */
export function refusalActsAsTodayImpl(
  state: Parameters<typeof runtimeEnvironmentIdUnlessTwin>[0],
  worktreeId: string,
  code: WindowRefusalCode
): boolean {
  return (
    code === 'host_not_owned' &&
    runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId }).kind !== 'resolved'
  )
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
  } else if (refusalActsAsTodayImpl(state, worktreeId, reply.code)) {
    handlers.asToday()
  } else {
    console.warn(`[layout-owner] ${command.type} refused:`, reply.code)
    handlers.refused?.(reply.code)
  }
}

export function sendLayoutApplyImpl(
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
  if (environmentId && !server) {
    return false
  }
  const hold =
    holdsPaneTree(command.type) && 'tabId' in command ? holdTabPaneTree(command.tabId) : null
  const tabHolds = handlers.drawn ? drawnTabHolds(worktreeId, command) : []
  const tabHold = tabHolds.length > 0 ? holdDrawnTabs(tabHolds) : null
  const { replied, release } = releaseLayoutApplyHolds(command.type, [hold, tabHold])
  const target: RuntimeClientTarget = server
    ? { kind: 'environment', environmentId: server.route.environmentId }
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
  const onReplied = handlers.replied
    ? () => {
        replied()
        handlers.replied?.()
      }
    : replied
  callLayoutApply(
    target,
    worktreeId,
    server?.command ?? command,
    answer,
    onReplied,
    server ? undefined : handlers.call
  )
  return true
}

export function sendToServerMainImpl(
  environmentId: string,
  worktreeId: string,
  command: WindowLayoutCommand,
  answer: (reply: LayoutApplyReply | null) => void
): void {
  callLayoutApply({ kind: 'environment', environmentId }, worktreeId, command, answer)
}

const keepWindowCopy = (): void => {}

export function recordLayoutApplyImpl(
  state: Parameters<typeof sendLayoutApplyImpl>[0],
  worktreeId: string,
  command: WindowLayoutCommand
): void {
  sendLayoutApplyImpl(state, worktreeId, command, {
    apply: keepWindowCopy,
    asToday: keepWindowCopy,
    drawn: true
  })
}
