// A person's own `/model` message chooses the chat's model, as a pick does.

import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'
import { beginClaudeInputWrite, finishClaudeInputWrite } from '../launch/claude-structured-options'
import { readClaudeSettingsApplied } from '../launch/claude-structured-session-options'
import { claudeExecutionObservations } from './claude-structured-execution-observations'

const SETTINGS_READ_TIMEOUT_MS = 2_000

const MODEL_COMMAND = /^\/model[ \t]+(\S.*?)\s*$/
/** Claude takes these in any case; the picker's rows hold them in lower case. */
const MODEL_ALIAS = /^(?:default|best|opus|sonnet|haiku|fable|opusplan)(?:\[1m\])?$/i

export type ClaudeModelCommand = {
  clientMessageId: string
  value: string
  /** The model choice the message was sent with. */
  chosen: string | undefined
  /** What the chat's record holds while nothing newer was chosen. */
  previous: string
  /** The model Claude's settings named just before the command. */
  ran: string | undefined
  fallback: ClaudeSession['modelFallback']
  waiter?: ClaudeDispatchWaiter
}

/** The model a person's message asks for; never one from agent mail or a chat app. */
export function claudeModelCommandValue(body: AgentJournalMessageItem): string | null {
  if (body.from || body.origin || body.connectorDelivery) {
    return null
  }
  const text = body.blocks
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')
  const value = MODEL_COMMAND.exec(text)?.[1]
  return value ? (MODEL_ALIAS.test(value) ? value.toLowerCase() : value) : null
}

export async function claudeModelCommand(
  session: ClaudeSession,
  input: { clientMessageId: string; executionOptions?: AgentSessionExecutionOptions },
  value: string,
  timeoutMs: number = SETTINGS_READ_TIMEOUT_MS
): Promise<ClaudeModelCommand> {
  const settings = await session.connection
    .getSettings({ timeoutMs: Math.min(timeoutMs, SETTINGS_READ_TIMEOUT_MS) })
    .catch(() => null)
  const ran = readClaudeSettingsApplied(settings)?.model
  const chosen = input.executionOptions?.model
  const commanded = session.commandedModel
  return {
    clientMessageId: input.clientMessageId,
    value,
    chosen,
    // Queued before an earlier command was saved, this one still follows it.
    previous:
      (commanded && commanded.replaced === chosen ? commanded.model : chosen) ??
      claudeExecutionObservations(session).model ??
      ran ??
      '',
    ran,
    fallback: session.modelFallback
  }
}

export function endedClaudeModelCommand(session: ClaudeSession): ClaudeModelCommand | undefined {
  return session.modelCommand?.waiter?.settledUuid ? session.modelCommand : undefined
}

/** Claude's settings prove the switch, since a failed command ends like one that worked. A fallback
 *  it made meanwhile is no choice of the person's. */
function commandedClaudeModel(
  session: ClaudeSession,
  { value, ran, fallback }: ClaudeModelCommand,
  applied: string
): string | null {
  const switched = ran !== undefined && applied !== ran && session.modelFallback === fallback
  if (applied !== value && !switched) {
    return null
  }
  // An alias stays one, as the person typed it; `default` names no model, so its answer is saved.
  return value === 'default' ? applied : value
}

/** Takes a `/model` that worked as this chat's model input, as an accepted write would be. */
export function adoptClaudeModelCommand(
  session: ClaudeSession,
  command: ClaudeModelCommand,
  settings: unknown
): StructuredAgentSessionOptionsReportedEvent['commandSelection'] {
  if (settings === null || session.modelCommand !== command) {
    return undefined
  }
  delete session.modelCommand
  const applied = readClaudeSettingsApplied(settings)?.model
  const model = applied ? commandedClaudeModel(session, command, applied) : null
  if (!model) {
    return undefined
  }
  finishClaudeInputWrite(session, beginClaudeInputWrite(session, 'model'))
  session.options.set('model', model)
  session.appliedInputOptions.set('model', model)
  session.commandedModel = { model, replaced: command.chosen }
  delete session.modelFallback
  session.translator?.modelMayHaveChanged()
  session.translator?.modelWritten(model)
  return {
    clientMessageId: command.clientMessageId,
    previous: { model: command.previous },
    next: { model }
  }
}
