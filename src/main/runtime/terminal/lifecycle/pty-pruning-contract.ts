import type { AgentUsageLimits } from '../../agent-session/agent-usage-limits-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { WorkerRecovery } from '../../orchestration/workers/worker-recovery-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { StartupPrompts } from '../../workspaces/startup/startup-prompts-contract'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { HeadlessScreens } from '../output/headless-screens-contract'
import type { PtyOutputIngestion } from '../output/pty-output-ingestion-contract'
import type { ReplacedProcessOutput } from '../output/pty-output-sequences'
import type { TerminalOutput } from '../output/terminal-output-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { PtyHost } from './pty-host-contract'

/** Forgets what is kept for a PTY that is gone or replaced. */
export type PtyPruning = {
  advancePtyLifecycleGeneration(ptyId: string): void
  /** The provider started a new process under this PTY's id. */
  replaceProviderProcess(
    ptyId: string,
    { replacesExisting, postSpawnSequence }: ReplacedProcessOutput
  ): void
  /** An exited process's title and status stay for display until a new process takes its id. */
  resetStateLeftByExitedProcess(ptyId: string): void
  pruneDisconnectedPtyTranscript(pty: RuntimePtyWorktreeRecord): void
  pruneDisconnectedPtyRecords(): void
  /** What an exit and a prune both forget: screens, scan state, trackers and spawn facts. */
  forgetProcess(ptyId: string): void
}

export type PtyPruningDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  ptyHost: PtyHost
  output: TerminalOutput
  screens: HeadlessScreens
  input: TerminalInput
  mail: AgentMail
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  startupPrompts: StartupPrompts
  workers: AgentWorkers
  recovery: WorkerRecovery
  usageLimits: AgentUsageLimits
  ingestion: PtyOutputIngestion
}
