import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { Late } from '../../parts/late'
import type { ChatTabs } from '../../session-tabs/chat/chat-tabs-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import type { PtyExits } from '../../terminal/lifecycle/pty-exits-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { PtyRegistry } from '../../terminal/lifecycle/pty-registry-contract'
import type { TerminalOutput } from '../../terminal/output/terminal-output-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { RuntimeOrchestration } from '../runtime-orchestration-contract'
import type { RuntimeLegacyWorkerTerminalRecoveryController } from '../terminal-authority/runtime-legacy-worker-terminal-recovery-controller'
import type {
  LostWorkerReport,
  RuntimeLegacyWorkerTerminalRecoveryPersistence
} from '../terminal-authority/runtime-legacy-worker-terminal-recovery-persistence'
import type { LegacyWorkerTerminalRecoveryResult } from '../terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { AgentWorkers } from './agent-workers-contract'
import type { PaneRestartOwner } from './restart-resume/restart-resume-holds'
import type { TerminalWorkerRestartResume } from './restart-resume/terminal-worker-restart-resume'

/** Finds and resumes workers after a restart. */
export type WorkerRecovery = {
  readonly lostWorkerReport: LostWorkerReport
  readonly legacyWorkerRecoveryPersistence: RuntimeLegacyWorkerTerminalRecoveryPersistence
  readonly legacyWorkerRecovery: RuntimeLegacyWorkerTerminalRecoveryController
  readonly terminalWorkerRestartResume: TerminalWorkerRestartResume

  continueAfterStartupRestoration(restoration: Promise<void>): Promise<void>
  reconcileLegacyWorkerTerminals(options?: {
    connectionId?: string
    materializeRenderer?: boolean
  }): Promise<LegacyWorkerTerminalRecoveryResult>
  paneRestartDispatchId(paneKey: string): string | null | undefined
  capturePaneRestartWorker(pane: AutomaticSwitchTerminalPane): PaneRestartWorker
  holdWorkerAcrossRestart(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: string,
    paneKey: string,
    owner?: PaneRestartOwner
  ): (() => void) | null | undefined
}

export type WorkerRecoveryDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  output: TerminalOutput
  input: TerminalInput
  tabs: SessionTabLists
  chats: ChatTabs
  workers: AgentWorkers

  registry: Late<PtyRegistry, 'refreshRecordsWithInventory' | 'restoreClientSessionOwnership'>
  exits: Late<PtyExits, 'onPtyExit'>
}

/** What the runtime service offers its callers from here. */
export const WORKER_RECOVERY_API = [
  'adoptTerminalOrphans',
  'capturePaneRestartWorker',
  'notePtyEndpointLoss',
  'notifySshStateChanged',
  'paneRestartDispatchId',
  'reconcileLegacyWorkerTerminals',
  'refreshRestoredOrchestrationAuthority',
  'reportWorkerStopsAcrossRestartOnce',
  'resumeWorkerOnSwitchedAccount',
  'terminalWorkerRestartOffers'
] as const
