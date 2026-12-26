import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchRuntime } from '#shared/agent-launch/startup/agent-launch-runtime'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { TerminalLaunchResult } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { Repo } from '#shared/repository/repo-types'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { Late } from '../../parts/late'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { PaneRestartCommands } from '../../session-lifecycle/projection/pane-restart-commands'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { StructuredChatHost } from '../../session-tabs/chat/structured-chat-host-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { StartupPrompts } from '../../workspaces/startup/startup-prompts-contract'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { RegisteredLaunches } from '../lifecycle/registered-launches'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { PaneLaunchConfigOf } from '../stop/hook-status-resume-records'
import type { FailedStartPanes } from './failed-start-panes'
import type {
  MobileTerminalCommand,
  MobileTerminalCommandOptions,
  MobileTerminalResumeCommand,
  RuntimeMobileTerminalCommands
} from './mobile-terminal-startup'
import type { RemoteTerminalCreates } from './remote-terminal-creates'
import type { SpawnedTerminals } from './spawned-terminals'
import type { TerminalSplits } from './terminal-splits'

/** Creates and splits terminals, and records how each was launched. */
export type TerminalLaunches = {
  readonly paneRestartCommands: PaneRestartCommands
  readonly registeredLaunches: RegisteredLaunches
  readonly resolveAgentLaunchRuntime: (
    scope: TerminalWorkspaceLaunchScope,
    agent: TuiAgent | undefined
  ) => AgentLaunchRuntime
  readonly mobileTerminalCommands: RuntimeMobileTerminalCommands
  /** Main's word on the Orca launch running in this pane now; the one check every saved note passes. */
  readonly getConversationLaunchStatement: PaneLaunchConfigOf

  expectAgentTab(worktreeId: string): void
  awaitsAgentTab(worktreeId: string): boolean
  noteAgentTabOpened(worktreeId: string): void
  getTerminalLaunchResult(ptyId: string): TerminalLaunchResult | undefined
  /** A startup's fact: the workspace it starts in, else the new worktree a create is making. */
  resolveStartupAgentLaunchRuntime(
    repo: Repo,
    agent: TuiAgent,
    scope?: TerminalWorkspaceLaunchScope
  ): {
    platform: NodeJS.Platform
    shell: AgentStartupShell | undefined
    launchRuntime: AgentLaunchRuntime | Error
  }
  createTerminal: FailedStartPanes['create']
  dedupeTerminalCreate: RemoteTerminalCreates['dedupe']
  getPtyExecutionHostMetadata(
    ptyId: string | null
  ): ReturnType<SpawnedTerminals['executionHostMetadata']>
  resolveMobileSessionResumeCommand(
    workspace: TerminalWorkspaceLaunchScope,
    record: Parameters<RuntimeMobileTerminalCommands['resolveResume']>[1]
  ): MobileTerminalResumeCommand | null
  resolveMobileSessionTerminalCommand(
    workspace: TerminalWorkspaceLaunchScope,
    opts: MobileTerminalCommandOptions
  ): Promise<MobileTerminalCommand>
  splitTerminal: TerminalSplits['split']
}

export type TerminalLaunchesDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  agents: PaneAgents
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  chatHost: StructuredChatHost
  restoredPanes: RestoredPanes
  startupPrompts: StartupPrompts

  restarts: Late<PaneRestarts, 'runningAgentPanes'>
  resume: Late<AgentResume, 'sleptAgents'>
  registry: Late<PtyRegistry, 'ensurePtyRecord' | 'recordPtyWorktree' | 'registerPty'>
}

/** What the runtime service offers its callers from here. */
export const TERMINAL_LAUNCHES_API = [
  'checkFreshTerminalStart',
  'clearSavedTerminalLaunchOnAgentHook',
  'createAgentSession',
  'createTerminal',
  'dedupeTerminalCreate',
  'ensureAgentSession',
  'getConversationLaunchStatement',
  'getLaunchStatementForPty',
  'getPtyExecutionHostMetadata',
  'getSetupTerminalTitle',
  'getTerminalLaunchResult',
  'hookSilentSendGuard',
  'isAttachedTerminalLive',
  'launchAgentTerminal',
  'listMobileSessionTerminalShellChoices',
  'planAgentPaneLaunch',
  'preparePtyExecutionContext',
  'rememberSavedTerminalLaunchResult',
  'resolveAgentTerminalCreateOptions',
  'splitTerminal',
  'splitTerminalPane',
  'startWindowTabTerminal'
] as const
