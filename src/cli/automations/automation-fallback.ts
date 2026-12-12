import type { AutomationBotTarget } from '../../shared/automation-bot-target'
import type { BotAgentSetup } from '../../shared/bots/bot-agent-setup'
import { getPresentStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit } from '../bots/bot-agent-setup-edit'
import { RuntimeClientError } from '../runtime/connection/types'

export function describeAgent(setup: BotAgentSetup): string {
  const choices = [
    setup.launch?.model,
    ...Object.entries(setup.launch?.options ?? {}).map(([key, value]) => `${key} ${value}`)
  ].filter(Boolean)
  return [setup.agent, ...choices].join(' · ')
}
export function fallbackEdit(
  flags: Map<string, string | boolean>
): Pick<AutomationBotTarget, 'fallbackSetup'> {
  const agent = getPresentStringFlag(flags, 'fallback-agent')
  const model = getPresentStringFlag(flags, 'fallback-model')
  const effort = getPresentStringFlag(flags, 'fallback-effort')
  if (agent === undefined && model === undefined && effort === undefined) {
    return {}
  }
  if (agent === 'none' && model === undefined && effort === undefined) {
    return { fallbackSetup: undefined }
  }
  if (agent !== 'claude' && agent !== 'codex') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Set --fallback-agent claude|codex with optional --fallback-model and --fallback-effort, or none to clear.'
    )
  }
  return { fallbackSetup: applyBotAgentSetupEdit({ agent }, { kind: 'set', agent, model, effort }) }
}
