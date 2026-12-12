import type { AgentLaunchSurfaceExecution } from './agent-launch-execution'
import type { CreatedSurface } from './agent-launch-executor'
import { terminalPromptCreateInputs } from './agent-launch-prompt-delivery'
import {
  assertTerminalLaunchAdmissible,
  terminalLaunchInputs
} from './agent-launch-surface-factories'

export async function createTerminalSurface(
  { intent, surfaces, signal }: AgentLaunchSurfaceExecution,
  workspace: { worktreeId: string; connectionId?: string | null }
): Promise<CreatedSurface> {
  assertTerminalLaunchAdmissible(intent, 'terminal')
  const prompt = terminalPromptCreateInputs(intent)
  const terminal = await surfaces.createTerminalAgent({
    worktreeId: workspace.worktreeId,
    agent: intent.agent,
    ...prompt,
    ...terminalLaunchInputs(intent),
    viewMode: 'terminal',
    ...(signal ? { signal } : {})
  })
  const carried = Boolean(prompt.startupPrompt && terminal.promptRodeLaunchCommand)
  return {
    outcome: {
      kind: 'terminal',
      handle: terminal.handle,
      ...(terminal.paneKey ? { paneKey: terminal.paneKey } : {})
    },
    terminalCreation: terminal.terminalCreation,
    ...(terminal.warning ? { warning: terminal.warning } : {}),
    ...(carried ? { promptRodeLaunchCommand: true } : {})
  }
}
