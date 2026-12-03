import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow } from 'electron'
import type { TerminalTabCreateReply } from '../../../shared/workspace-layout/terminal-surfaces/terminal-reveal-identity'
import type { RuntimeNotifier } from '../../runtime/client/events/runtime-notifier-contract'

type RevealTerminalSessionOpts = Parameters<
  NonNullable<RuntimeNotifier['revealTerminalSession']>
>[1]
type RevealTerminalSessionResult = {
  tabId: string
  title?: string | null
  identity?: TerminalTabCreateReply['identity']
}

/** Ask the workspace's owning window to reveal a terminal session and wait for its exact reply. */
export function revealTerminalSessionInWindow(
  ownerWindow: BrowserWindow | null,
  sendToWindow: (window: BrowserWindow | null, channel: string, payload: unknown) => boolean,
  worktreeId: string,
  opts: RevealTerminalSessionOpts
): Promise<RevealTerminalSessionResult> {
  return new Promise((resolve, reject) => {
    if (!ownerWindow || ownerWindow.isDestroyed() || ownerWindow.webContents.isDestroyed()) {
      reject(new Error('runtime_unavailable'))
      return
    }
    const targetWebContents = ownerWindow.webContents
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
    const timer = setTimeout(() => {
      ipcMain.removeListener('terminal:tabCreateReply', handler)
      reject(new Error('Terminal reveal timed out'))
    }, 10_000)
    const handler = (event: Electron.IpcMainEvent, reply: TerminalTabCreateReply): void => {
      // Renderer-supplied request IDs confer no authority; only the owning window can satisfy reveal.
      if (event.sender !== targetWebContents || reply.requestId !== requestId) {
        return
      }
      clearTimeout(timer)
      ipcMain.removeListener('terminal:tabCreateReply', handler)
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
    ipcMain.on('terminal:tabCreateReply', handler)
    const sent = sendToWindow(ownerWindow, 'ui:createTerminal', {
      requestId,
      worktreeId,
      ptyId: opts.ptyId,
      title: opts.title ?? undefined,
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
      ...(opts.launchConfig ? { launchConfig: opts.launchConfig } : {}),
      ...(opts.launchToken ? { launchToken: opts.launchToken } : {}),
      ...(opts.launchAgent ? { launchAgent: opts.launchAgent } : {}),
      ...(opts.viewMode ? { viewMode: opts.viewMode } : {}),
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
      ...(opts.splitTelemetrySource !== undefined
        ? { splitTelemetrySource: opts.splitTelemetrySource }
        : {}),
      ...(opts.focus !== undefined ? { focus: opts.focus } : {})
    })
    if (!sent) {
      clearTimeout(timer)
      ipcMain.removeListener('terminal:tabCreateReply', handler)
      reject(new Error('runtime_unavailable'))
    }
  })
}
