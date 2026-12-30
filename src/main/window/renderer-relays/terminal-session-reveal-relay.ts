import { randomUUID } from 'node:crypto'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'
import type { TerminalTabCreateReply } from '../../../shared/workspace-layout/terminal-surfaces/terminal-reveal-identity'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import { addFanoutListener } from '../../runtime/events/event-listener-fanout'
import {
  resolveRevealTargetWindow,
  type ResolveRevealTargetWindowArgs
} from '../workspace-window-owner'
import type { RendererReplyEvent, RendererReplySource } from './renderer-reply-source'

type RevealSessionOpts = Parameters<RuntimeNotifier['revealTerminalSession']>[1]
type RevealSessionResult = {
  tabId: string
  title?: string | null
  identity?: TerminalTabCreateReply['identity']
}

export function revealTerminalSessionInHoldingWindow(args: {
  worktreeId: string
  opts: RevealSessionOpts
  resolveTarget: Omit<ResolveRevealTargetWindowArgs, 'worktreeId' | 'ptyId'>
  sendToWindow: (
    target: PtyRendererDelivery,
    channel: 'ui:createTerminal',
    payload: unknown
  ) => boolean
  replySource: RendererReplySource
}): Promise<RevealSessionResult> {
  const { worktreeId, opts, resolveTarget, sendToWindow, replySource } = args
  return new Promise((resolve, reject) => {
    const requestId = randomUUID()
    const expectedIdentity = opts.expectedProcessIdentity
      ? opts.tabId && opts.leafId
        ? { worktreeId, tabId: opts.tabId, leafId: opts.leafId, ptyId: opts.ptyId }
        : null
      : undefined
    if (expectedIdentity === null) {
      reject(new Error('terminal_reveal_identity_required'))
      return
    }
    const targetWindow = resolveRevealTargetWindow({
      ...resolveTarget,
      worktreeId,
      ptyId: opts.ptyId
    })
    if (!targetWindow) {
      reject(new Error('runtime_unavailable'))
      return
    }
    const targetWebContentsId = targetWindow.webContents.id
    const timer = setTimeout(() => {
      releaseReply()
      reject(new Error('Terminal reveal timed out'))
    }, 10_000)
    const handler = (event: RendererReplyEvent, reply: TerminalTabCreateReply): void => {
      // Renderer-supplied request IDs confer no authority; only the holding window can satisfy reveal.
      if (event.sender.id !== targetWebContentsId || reply.requestId !== requestId) {
        return
      }
      clearTimeout(timer)
      releaseReply()
      if (reply.error) {
        reject(new Error(reply.error))
        return
      }
      if (
        expectedIdentity &&
        (!reply.identity ||
          reply.identity.worktreeId !== expectedIdentity.worktreeId ||
          reply.identity.tabId !== expectedIdentity.tabId ||
          reply.identity.leafId !== expectedIdentity.leafId ||
          reply.identity.ptyId !== expectedIdentity.ptyId)
      ) {
        reject(new Error('terminal_reveal_identity_mismatch'))
        return
      }
      resolve({
        tabId: reply.tabId!,
        title: reply.title,
        ...(reply.identity ? { identity: reply.identity } : {})
      })
    }
    const releaseReply = addFanoutListener(replySource, 'terminal:tabCreateReply', handler)
    const sent = sendToWindow(targetWindow, 'ui:createTerminal', {
      requestId,
      worktreeId,
      ptyId: opts.ptyId,
      title: opts.title ?? undefined,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.launchConfig ? { launchConfig: opts.launchConfig } : {}),
      ...(opts.launchToken ? { launchToken: opts.launchToken } : {}),
      ...(opts.launchAgent ? { launchAgent: opts.launchAgent } : {}),
      ...(opts.viewMode ? { viewMode: opts.viewMode } : {}),
      ...(opts.customTerminalAgentId
        ? { customTerminalAgentId: opts.customTerminalAgentId, viewMode: 'terminal' as const }
        : {}),
      ...(opts.targetGroupId ? { targetGroupId: opts.targetGroupId } : {}),
      ...(opts.afterTabId ? { afterTabId: opts.afterTabId } : {}),
      ...(opts.shellOverride ? { shellOverride: opts.shellOverride } : {}),
      activate: opts.activate !== false,
      ...(opts.presentation ? { presentation: opts.presentation } : {}),
      ...(opts.surfaceOwner === false ? { surfaceOwner: false } : {}),
      ...(opts.agentLaunchViewer ? { agentLaunchViewer: opts.agentLaunchViewer } : {}),
      // Pre-mint tabId to match the PTY paneKey so hook events reach the correct tab.
      ...(opts.tabId !== undefined ? { tabId: opts.tabId } : {}),
      ...(opts.leafId !== undefined ? { leafId: opts.leafId } : {}),
      ...(opts.splitFromLeafId !== undefined ? { splitFromLeafId: opts.splitFromLeafId } : {}),
      ...(opts.splitDirection !== undefined ? { splitDirection: opts.splitDirection } : {}),
      ...(opts.equalizeSplit !== undefined ? { equalizeSplit: opts.equalizeSplit } : {}),
      ...(opts.splitTelemetrySource !== undefined
        ? { splitTelemetrySource: opts.splitTelemetrySource }
        : {}),
      ...(opts.focus !== undefined ? { focus: opts.focus } : {})
    })
    if (!sent) {
      clearTimeout(timer)
      releaseReply()
      reject(new Error('runtime_unavailable'))
    }
  })
}
