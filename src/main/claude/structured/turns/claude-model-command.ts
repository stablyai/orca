// A person's own `/model` message chooses the chat's model, as a pick does.

import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { asPlainRecord } from '#shared/validation/plain-record'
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
  /** The model Claude's own list says `value` runs, when it lists it. */
  resolved?: string
  /** Sent by agent mail or a chat app: it moves Claude but never chooses the chat's model. */
  excluded: boolean
  /** The model choice the message was sent with. */
  chosen: string | undefined
  /** What the chat's record holds while nothing newer was chosen. */
  previous: string
  /** The model Claude's settings named just before the command. */
  ran: string | undefined
  fallback: ClaudeSession['modelFallback']
  /** An earlier command could still run after `ran` was read, so a new model may be that one's. */
  overlaps: boolean
  /** The chat's pick count when this message's preparation began. */
  picks: number | undefined
  waiter?: ClaudeDispatchWaiter
  /** The command before this one, while its own switch is unsaved. */
  earlier?: ClaudeModelCommand
}

export function readClaudeModelCommand(
  body: AgentJournalMessageItem
): Pick<ClaudeModelCommand, 'value' | 'excluded'> | null {
  const text = body.blocks
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')
  const value = MODEL_COMMAND.exec(text)?.[1]
  return value
    ? {
        value: MODEL_ALIAS.test(value) ? value.toLowerCase() : value,
        excluded: Boolean(body.from || body.origin || body.connectorDelivery)
      }
    : null
}

export async function claudeModelCommand(
  session: ClaudeSession,
  input: { clientMessageId: string; executionOptions?: AgentSessionExecutionOptions },
  asked: Pick<ClaudeModelCommand, 'value' | 'excluded'>,
  picks: number | undefined,
  timeoutMs: number = SETTINGS_READ_TIMEOUT_MS
): Promise<ClaudeModelCommand> {
  const running = unsavedCommands(session).filter(
    ({ waiter }) => waiter && session.dispatchWaiters.includes(waiter)
  )
  const [settings, resolved] = await Promise.all([
    session.connection
      .getSettings({ timeoutMs: Math.min(timeoutMs, SETTINGS_READ_TIMEOUT_MS) })
      .catch(() => null),
    listedClaudeModel(session, asked.value)
  ])
  const ran = readClaudeSettingsApplied(settings)?.model
  const chosen = input.executionOptions?.model
  return {
    clientMessageId: input.clientMessageId,
    ...asked,
    ...(resolved ? { resolved } : {}),
    chosen,
    previous: chosen ?? claudeExecutionObservations(session).model ?? ran ?? '',
    // An excluded command still running could be what changes the model after this read.
    ran: running.some(({ excluded }) => excluded) ? undefined : ran,
    fallback: session.modelFallback,
    overlaps: running.length > 0,
    picks
  }
}

/** Reads the start-up answer the connection keeps; Claude is not asked again. */
async function listedClaudeModel(
  session: ClaudeSession,
  value: string
): Promise<string | undefined> {
  const started = asPlainRecord(await session.connection.initializationResult().catch(() => null))
  const rows = Array.isArray(started?.models) ? started.models.map(asPlainRecord) : []
  const resolved = rows.find((row) => row?.value === value && row.disabled !== true)?.resolvedModel
  return typeof resolved === 'string' ? resolved : undefined
}

/** Newest first. */
function unsavedCommands(session: ClaudeSession): ClaudeModelCommand[] {
  const commands: ClaudeModelCommand[] = []
  for (let command = session.modelCommand; command; command = command.earlier) {
    commands.push(command)
  }
  return commands
}

/** Follows a command as it is written; false when it cannot choose the chat's model. */
export function admitClaudeModelCommand(
  session: ClaudeSession,
  command: ClaudeModelCommand,
  waiter: ClaudeDispatchWaiter
): boolean {
  if (command.picks !== session.modelPicks) {
    // Claude still runs the command, so the pick is written again before the next turn.
    session.appliedInputOptions.delete('model')
    return false
  }
  session.modelCommand = { ...command, waiter, earlier: session.modelCommand }
  return !command.excluded
}

/** The newest command Claude has finished, unless a newer one may already have changed the model. */
export function endedClaudeModelCommand(session: ClaudeSession): ClaudeModelCommand | undefined {
  const reached = unsavedCommands(session).find(
    ({ waiter }) => waiter?.settledUuid || waiter?.commandLifecycle === 'started'
  )
  return reached?.waiter?.settledUuid ? reached : undefined
}

/** Claude's settings prove the switch, since a failed command ends like one that worked. A fallback
 *  it made meanwhile is no choice of the person's. */
function commandedClaudeModel(
  { value, resolved, excluded, ran, fallback, overlaps }: ClaudeModelCommand,
  applied: string,
  appliedFallback: ClaudeSession['modelFallback']
): string | null {
  if (excluded) {
    return null
  }
  // Claude runs what was asked for, even if something else had already switched it there.
  if (applied === value || applied === resolved) {
    return value === 'default' ? applied : value
  }
  if (ran === undefined || applied === ran || appliedFallback !== fallback) {
    return null
  }
  // An alias stays one, as the person typed it; `default` names no model, so its answer is saved.
  return value === 'default' || overlaps ? applied : value
}

/** The last command that chose a model. What Claude ran just before a later one proves it. */
function workedClaudeModelCommand(
  command: ClaudeModelCommand,
  applied: string | undefined,
  fallback: ClaudeSession['modelFallback']
): { command: ClaudeModelCommand; model: string } | null {
  const model = applied && commandedClaudeModel(command, applied, fallback)
  if (model) {
    return { command, model }
  }
  return command.earlier
    ? workedClaudeModelCommand(command.earlier, command.ran, command.fallback)
    : null
}

/** Takes a `/model` that worked as this chat's model input, as an accepted write would be. */
export function adoptClaudeModelCommand(
  session: ClaudeSession,
  command: ClaudeModelCommand,
  settings: unknown
): StructuredAgentSessionOptionsReportedEvent['commandSelection'] {
  if (settings === null || endedClaudeModelCommand(session) !== command) {
    return undefined
  }
  const applied = readClaudeSettingsApplied(settings)?.model
  const worked = workedClaudeModelCommand(command, applied, session.modelFallback)
  const newer = unsavedCommands(session).find(({ earlier }) => earlier === command)
  if (!newer) {
    delete session.modelCommand
  }
  const selection = worked
    ? adoptWorkedModel(session, worked, worked.command === command)
    : undefined
  if (newer) {
    // Claude has not started the newer command, so this answer is what it runs before it.
    Object.assign(newer, {
      earlier: undefined,
      ran: applied,
      fallback: session.modelFallback,
      overlaps: false
    })
  }
  return selection
}

function adoptWorkedModel(
  session: ClaudeSession,
  { command, model }: { command: ClaudeModelCommand; model: string },
  latest: boolean
): StructuredAgentSessionOptionsReportedEvent['commandSelection'] {
  const commanded = session.commandedModel
  // Queued before an earlier command was saved, this one still follows it.
  const previous = commanded?.replaced.includes(command.chosen) ? commanded.model : command.previous
  finishClaudeInputWrite(session, beginClaudeInputWrite(session, 'model'))
  session.options.set('model', model)
  session.appliedInputOptions.set('model', model)
  session.commandedModel = { model, replaced: [...(commanded?.replaced ?? []), command.chosen] }
  if (latest || session.modelFallback === command.fallback) {
    delete session.modelFallback
  }
  session.translator?.modelMayHaveChanged()
  session.translator?.modelWritten(model)
  return {
    clientMessageId: command.clientMessageId,
    previous: { model: previous },
    next: { model }
  }
}
