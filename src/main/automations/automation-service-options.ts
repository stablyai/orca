import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationPrecheckResult,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import type { AutomationBotRunTarget } from './bot-run-target'
import type { BotDeliverOnlyOutcome } from './bot-deliver-only'
import type { AutomationLaunchGate } from './launch/automation-launch-gate'
import type { PublishAutomationsChanged } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import type * as Launch from './launch/automation-launch'
import type { AutomationRunTerminalObserver } from './observation/run-completion-watcher'
import type { RunTerminalRetention } from './terminal-retention/run-terminal-retention'
import type { AutomationService } from './automation-service'

export type AutomationServiceOptions = {
  tickMs?: number
  claudeUsage?: AutomationUsageClient
  codexUsage?: AutomationUsageClient
  allowRemoteHostScheduling?: boolean
  terminalLauncher?: Launch.AutomationTerminalLauncher
  botDispatcher?: Launch.AutomationBotLauncher
  botDeliverOnly?: (input: {
    automation: Automation
    run: AutomationRun
    target: AutomationBotRunTarget
    precheckResult: AutomationPrecheckResult
    gate?: AutomationLaunchGate
  }) => Promise<BotDeliverOnlyOutcome>
  onRunRefused?: (automation: Automation, error: string) => void
  /** A run that never started its agent: a launch step timed out or a restart stranded it. One
   *  notice per automation, so repeated failures update it instead of stacking. */
  onRunNotLaunched?: (automation: Automation) => void
  chatDispatcher?: Launch.AutomationLauncher
  terminalObserver?: AutomationRunTerminalObserver
  isHostQuitting?: () => boolean
  onAutomationsChanged?: PublishAutomationsChanged
  runTerminalRetention?: (service: AutomationService) => RunTerminalRetention
}
