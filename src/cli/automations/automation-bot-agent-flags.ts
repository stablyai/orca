// A bot automation's own agent flags: --agent, --model, --effort and --bot-fallback.
import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent } from '../../shared/bot-types'
import {
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import type { BotAgentSetupEdit } from '../bots/bot-agent-setup-edit'

/** Read like worker-start's --agent, --model and --effort; undefined when none is given. */
export function getBotAgentSetupEdit(
  flags: Map<string, string | boolean>
): BotAgentSetupEdit | undefined {
  // An empty --agent must fail: a dropped override silently runs the automation on the bot's own agent.
  const agent = getPresentStringFlag(flags, 'agent')
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  if (agent === undefined && model === undefined && effort === undefined) {
    return undefined
  }
  if (agent === 'bot') {
    if (model !== undefined || effort !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        "--agent bot uses the bot's own model; drop --model and --effort."
      )
    }
    return { kind: 'clear' }
  }
  if (agent !== undefined) {
    const rawAgent: string = agent
    if (!isBotAgent(agent)) {
      const heldBack = BOT_HELD_BACK_AGENTS.some((entry) => entry === rawAgent)
      throw new RuntimeClientError(
        'invalid_argument',
        `Bots can't run on ${rawAgent}${heldBack ? ' yet' : ''}; use one of: ${BOT_AGENTS.join(', ')}.`
      )
    }
  }
  return { kind: 'set', ...(agent ? { agent } : {}), model, effort }
}

/** --bot-fallback on|off; undefined when not given. */
export function getBotFallbackFlag(flags: Map<string, string | boolean>): boolean | undefined {
  const raw = getOptionalStringFlagAllowingEmpty(flags, 'bot-fallback')
  if (raw === undefined || raw === 'on' || raw === 'off') {
    return raw === undefined ? undefined : raw === 'on'
  }
  throw new RuntimeClientError('invalid_argument', '--bot-fallback must be on or off')
}
