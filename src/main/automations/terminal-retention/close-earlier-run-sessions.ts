import type { AutomationLauncher } from '../launch/automation-launch'
import type { RunTerminalRetention } from './run-terminal-retention'

/** In the automation's lane, before a run launches: close its earlier runs' sessions; a failure never blocks the run. */
export async function closeEarlierRunSessions(
  retention: RunTerminalRetention | null,
  request: Pick<Parameters<AutomationLauncher>[0], 'automation' | 'run'>
): Promise<void> {
  // Bot run chats close on the bot's own setting.
  if (!retention || request.automation.bot) {
    return
  }
  try {
    await retention.closePreviousRuns(request.automation, request.run.id)
  } catch (error) {
    console.warn('[automations] could not close earlier run sessions:', error)
  }
}
