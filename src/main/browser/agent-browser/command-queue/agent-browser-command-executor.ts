import type { WebContents } from 'electron'
import type { BrowserError } from '../../browser-error'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { AgentBrowserExecOptions } from '../helper-process/agent-browser-exec-options'
import type { BrowserAuthNoticeProfile } from '../observation/browser-auth-notice'
import type { AgentBrowserSession } from '../session-lifecycle/agent-browser-session'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import type { AgentPageCommands } from './agent-page-commands'
import type { EnqueueTargetedCommandOptions } from './agent-browser-queued-command'

type EnqueueCommand = <T>(
  worktreeId: string | undefined,
  browserPageId: string | undefined,
  execute: (sessionName: string, target: ResolvedBrowserCommandTarget) => Promise<T>,
  options?: EnqueueTargetedCommandOptions
) => Promise<T>

/** What the bridge core offers its command groups; each group picks only the members it uses. */
export type AgentBrowserCommandExecutor = {
  readonly browserManager: BrowserManager
  readonly sessions: { get: (sessionName: string) => AgentBrowserSession | undefined }
  enableRoutes: (name: string, patterns?: string[]) => Promise<string[]>
  disableRoutes: (name: string) => Promise<void>
  enqueueTargetedCommand: AgentPageCommands['enqueueTargetedCommand']
  enqueuePageAction: EnqueueCommand
  enqueueInertAction: EnqueueCommand
  /** `Reply` is the shape agent-browser documents for the command's `--json` data. */
  execAgentBrowser: <Reply>(
    sessionName: string,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions
  ) => Promise<Reply>
  ensureSession: (
    sessionName: string,
    browserPageId: string,
    webContentsId: number
  ) => Promise<void>
  connectDeviceSession: (sessionName: string, session: AgentBrowserSession) => Promise<void>
  assertCommandAdmission: () => void
  resolveCommandTarget: (
    worktreeId?: string,
    browserPageId?: string
  ) => ResolvedBrowserCommandTarget
  getRegisteredPageWebContentsId: (browserPageId: string, worktreeId?: string) => number | undefined
  getWebContents: (webContentsId: number) => WebContents | null
  registeredTabsWithoutPopups: () => Map<string, number>
  requireTargetWebContents: (target: ResolvedBrowserCommandTarget) => WebContents
  livePageUrls: (target: ResolvedBrowserCommandTarget) => string[]
  createPageUnavailableError: (sessionName: string) => BrowserError
  resolveAuthNoticeProfile: (browserPageId: string) => BrowserAuthNoticeProfile
  forgetDeltaBaseline: (sessionName: string) => void
  isSessionScopedToChildFrame: (sessionName: string) => boolean
  notePassthroughFrameScope: (
    sessionName: string,
    webContentsId: number,
    args: readonly string[],
    result?: unknown,
    failed?: boolean
  ) => void
}
