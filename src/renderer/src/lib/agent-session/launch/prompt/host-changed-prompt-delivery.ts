import type { LaunchAgentStartupPromptPlan } from './launch-agent-startup-prompt-plan'
import type {
  CreatedWebRuntimeSessionTerminal,
  HandoffReceipt
} from '@/runtime/hosted-terminals/creation/terminal-create-contracts'

export function recordHostChangedPromptDelivery(args: {
  receipt?: HandoffReceipt
  hasPrompt: boolean
  created: CreatedWebRuntimeSessionTerminal
  startup: LaunchAgentStartupPromptPlan
  sameHost: () => boolean
}): boolean {
  const carried = Boolean(
    args.receipt &&
    args.hasPrompt &&
    args.created.outcome.status === 'created' &&
    args.startup.pasteDraftAfterLaunch === null &&
    !args.sameHost()
  )
  if (carried) {
    args.receipt!.hostChangedDuringLaunch = true
  }
  return carried
}
