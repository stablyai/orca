import type { AutomationBotTarget } from '../../shared/automation-bot-target'
import type { BotAgentSetup } from '../../shared/bots/settings/bot-agent-setup'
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

function readChoice(flags: Map<string, string | boolean>, prefix: 'fallback' | 'second-fallback') {
  const agent = getPresentStringFlag(flags, `${prefix}-agent`)
  const model = getPresentStringFlag(flags, `${prefix}-model`)
  const effort = getPresentStringFlag(flags, `${prefix}-effort`)
  if (model === undefined && effort === undefined) {
    if (agent === undefined) {
      return undefined
    }
    if (agent === 'none') {
      return null
    }
  }
  if (
    agent !== 'claude' &&
    agent !== 'codex' &&
    !(agent === 'antigravity' && model?.startsWith('gemini-'))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Set --${prefix}-agent claude|codex|antigravity (Gemini model required), or none to clear.`
    )
  }
  return applyBotAgentSetupEdit({ agent }, { kind: 'set', agent, model, effort })
}

export function fallbackEdit(
  flags: Map<string, string | boolean>
): Pick<AutomationBotTarget, 'fallbackSetup' | 'secondFallbackSetup'> {
  const first = readChoice(flags, 'fallback')
  const second = readChoice(flags, 'second-fallback')
  if (first === null && second) {
    throw new RuntimeClientError('invalid_argument', 'A second fallback needs a first fallback.')
  }
  return {
    ...(first !== undefined ? { fallbackSetup: first ?? undefined } : {}),
    ...(second !== undefined || first === null ? { secondFallbackSetup: second ?? undefined } : {})
  }
}
