import type { BotAgent } from '../../shared/bot-types'
import { mergeBotAgentSetup, type BotAgentSetup } from '../../shared/bots/bot-agent-setup'
import { RuntimeClientError } from '../runtime/connection/types'

/** --agent, --model and --effort on a bot's automation; `--agent bot` goes back to the bot's own. */
export type BotAgentSetupEdit =
  | { kind: 'clear' }
  | { kind: 'set'; agent?: BotAgent; model?: string; effort?: string }

/**
 * The setup an edit leaves, from what runs now (`base`): the same agent keeps its launch and takes
 * the new choices; another agent starts from its own defaults, since a launch belongs to its agent.
 */
export function applyBotAgentSetupEdit(
  base: BotAgentSetup,
  edit: BotAgentSetupEdit
): BotAgentSetup | undefined
export function applyBotAgentSetupEdit(
  base: Partial<BotAgentSetup>,
  edit: BotAgentSetupEdit
): Partial<BotAgentSetup> | undefined
export function applyBotAgentSetupEdit(
  base: Partial<BotAgentSetup>,
  edit: BotAgentSetupEdit
): Partial<BotAgentSetup> | undefined {
  if (edit.kind === 'clear') {
    return undefined
  }
  const merged = mergeBotAgentSetup(base, edit)
  if (!merged.ok) {
    throw new RuntimeClientError('invalid_argument', merged.message)
  }
  return merged.setup
}
