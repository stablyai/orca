import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import { captureRemoteCliBrowserRevocation } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'

export type UnqueuedTargetExecutor = Pick<
  AgentBrowserCommandExecutor,
  'assertCommandAdmission' | 'resolveCommandTarget' | 'getWebContents'
>

/** The page for a command that runs at once instead of waiting its turn in the page's queue. */
export function resolveUnqueuedTarget(
  executor: Omit<UnqueuedTargetExecutor, 'getWebContents'>,
  worktreeId?: string,
  browserPageId?: string
): ResolvedBrowserCommandTarget {
  executor.assertCommandAdmission()
  const assertNotRevoked = captureRemoteCliBrowserRevocation()
  const target = executor.resolveCommandTarget(worktreeId, browserPageId)
  assertNotRevoked(target.webContentsId)
  return target
}

export function requireUnqueuedWebContents(
  executor: UnqueuedTargetExecutor,
  worktreeId?: string,
  browserPageId?: string
): WebContents {
  const { webContentsId } = resolveUnqueuedTarget(executor, worktreeId, browserPageId)
  const wc = executor.getWebContents(webContentsId)
  if (!wc) {
    throw new BrowserError('browser_no_tab', 'Tab is no longer available')
  }
  return wc
}
