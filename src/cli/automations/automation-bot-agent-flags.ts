// A bot automation's own agent flags: --agent, --model, --effort and --bot-fallback.
import type { HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveBotAgentId } from '../bots/bot-agent-id'
import type { BotAgentSetupEdit } from '../bots/bot-agent-setup-edit'

/** Read like worker-start's --agent, --model and --effort; undefined when none is given. */
export function getBotAgentSetupEdit(
  flags: Map<string, string | boolean>
): BotAgentSetupEdit | undefined {
  // Blank --agent/--model/--effort must fail instead of falling back to the bot's default.
  const agent = getPresentNonBlankStringFlag(flags, 'agent')
  const model = getPresentNonBlankStringFlag(flags, 'model')
  const effort = getPresentNonBlankStringFlag(flags, 'effort')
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
  return { kind: 'set', ...(agent ? { agent } : {}), model, effort }
}

/** The edit with a custom ACP agent's name as its ID. */
export async function resolveBotAgentSetupEdit(
  client: HandlerContext['client'],
  flags: Map<string, string | boolean>
): Promise<BotAgentSetupEdit | undefined> {
  const edit = getBotAgentSetupEdit(flags)
  return edit?.kind === 'set' && edit.agent
    ? { ...edit, agent: await resolveBotAgentId(client, edit.agent) }
    : edit
}

/** --bot-fallback on|off; undefined when not given. */
export function getBotFallbackFlag(flags: Map<string, string | boolean>): boolean | undefined {
  const raw = getOptionalStringFlagAllowingEmpty(flags, 'bot-fallback')
  if (raw === undefined || raw === 'on' || raw === 'off') {
    return raw === undefined ? undefined : raw === 'on'
  }
  throw new RuntimeClientError('invalid_argument', '--bot-fallback must be on or off')
}
