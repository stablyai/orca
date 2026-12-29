import type {
  AgentLaunchIntent,
  AgentLaunchModeReceipt
} from '../../shared/agent-launch/contracts/agent-launch-intent'
import { workspaceKindForLaunchTarget } from '../../shared/agent-launch/contracts/workspace-launch-kind'
import {
  decideAgentLaunchMode,
  DEFAULT_LAUNCH_VOCABULARY,
  type AgentLaunchModeVocabulary
} from './agent-launch-mode'
import { readAgentLaunchModeSettings } from './agent-launch-mode-settings'

/** The same preflight is used for admission and execution, before workspace creation. */
export function decideAgentLaunchIntentMode(execution: {
  intent: AgentLaunchIntent
  runtime: { parts: { host: Parameters<typeof readAgentLaunchModeSettings>[0] } }
  terminalOnly?: boolean
  callerRendersStructured?: boolean
  vocabulary?: AgentLaunchModeVocabulary
}): AgentLaunchModeReceipt {
  const { intent, runtime } = execution
  return decideAgentLaunchMode({
    placement: {
      agent: intent.agent,
      workspaceKind: workspaceKindForLaunchTarget(intent.target),
      ...(intent.reuseTerminal ? { terminal: intent.reuseTerminal.handle } : {}),
      ...(intent.cwd ? { cwd: intent.cwd } : {}),
      ...(intent.target.kind === 'existing' && intent.target.workspacePath
        ? { workspacePath: intent.target.workspacePath }
        : {}),
      ...(execution.callerRendersStructured === false ? { callerRendersStructured: false } : {})
    },
    settings: execution.terminalOnly
      ? undefined
      : readAgentLaunchModeSettings(runtime.parts.host, intent),
    ...(execution.terminalOnly ? { terminalOnly: true } : {}),
    ...(intent.surface ? { surface: intent.surface } : {}),
    vocabulary: execution.vocabulary ?? DEFAULT_LAUNCH_VOCABULARY
  })
}
