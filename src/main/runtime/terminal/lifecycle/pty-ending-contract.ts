import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { SessionTabClosing } from '../../session-lifecycle/close/session-tab-closing-contract'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { HeadlessScreens } from '../output/headless-screens-contract'
import type { TerminalOutput } from '../output/terminal-output-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { TerminalStops } from '../stop/terminal-stops-contract'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { TerminalViews } from '../view/terminal-views-contract'
import type { PtyBudgetCoverage } from './pty-budget-coverage-contract'
import type { PtyHost } from './pty-host-contract'
import type { PtyPruning } from './pty-pruning-contract'

/** Everything that happens when a terminal's process ends, in order. */
export type PtyEnding = {
  endPty(
    ptyId: string,
    exitCode: number,
    exitIncarnationId?: PtyIncarnationId,
    options?: {
      hostExitConfirmed?: boolean
      cause?: TerminalExitCause
      providerExitObserved?: boolean
      viewShown?: boolean
      hostLost?: boolean
      paneRespawning?: boolean
    }
  ): Promise<void>
}

export type PtyEndingDeps = {
  mainSurfaces: MainSurfaces
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  ptyHost: PtyHost
  budgetCoverage: PtyBudgetCoverage
  output: TerminalOutput
  screens: HeadlessScreens
  views: TerminalViews
  input: TerminalInput
  mail: AgentMail
  tabs: SessionTabLists
  tabClose: SessionTabClosing
  restoredPanes: RestoredPanes
  stops: TerminalStops
  workers: AgentWorkers
  pruning: PtyPruning
}
