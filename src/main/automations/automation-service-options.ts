import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import type { PublishAutomationsChanged } from '../../shared/remote-runtime/session-graph/runtime-client-events'
import type { BotPrecheckHomeOf } from './dispatch/bot-automation-precheck-env'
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
  botPrecheckHomeOf?: BotPrecheckHomeOf
  onRunRefused?: (automation: Automation, error: string) => void
  /** A run that never started its agent: a launch step timed out or a restart stranded it. One
   *  notice per automation, so repeated failures update it instead of stacking. */
  onRunNotLaunched?: (automation: Automation) => void
  /** Scheduled runs paused themselves after repeated failures; called once per day per automation. */
  onRunsMuted?: (automation: Automation, consecutiveFailures: number) => void
  chatDispatcher?: Launch.AutomationLauncher
  terminalObserver?: AutomationRunTerminalObserver
  isHostQuitting?: () => boolean
  onAutomationsChanged?: PublishAutomationsChanged
  runTerminalRetention?: (service: AutomationService) => RunTerminalRetention
}
