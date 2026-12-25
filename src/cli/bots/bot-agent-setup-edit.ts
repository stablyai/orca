import type { BotAgent } from '../../shared/bot-types'
import type { BotAgentSetup } from '../../shared/bots/settings/bot-agent-setup'
import { BotLaunchSchema, botLaunchFromChoices } from '../../shared/bots/chats/bot-launch'
import { piModelOptionIdRefusal } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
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
  const agent = edit.agent ?? base.agent
  const kept = agent === base.agent ? base.launch : undefined
  const launch = botLaunchFromChoices({
    model: edit.model ?? kept?.model,
    options: { ...kept?.options, ...(edit.effort ? { effort: edit.effort } : {}) }
  })
  if (launch && !BotLaunchSchema.safeParse(launch).success) {
    throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
  }
  // Pi chats select a model over RPC by exact provider and id, so a bare id fails every run.
  const piRefusal =
    agent === 'pi' && launch?.model ? piModelOptionIdRefusal(launch.model) : undefined
  if (piRefusal) {
    throw new RuntimeClientError('invalid_argument', piRefusal)
  }
  return { agent, ...(launch ? { launch } : {}) }
}
