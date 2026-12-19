import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../shared/agent-session/options/protocol/agent-session-options-result'
import { structuredModelEfforts } from '../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { RuntimeClientError } from '../runtime/connection/types'

export type ChatModelPick = { model?: string; effort?: string }

export type ChatOptionWrite = { key: 'model' | 'effort'; value: string }

type ChatOptions = Pick<AgentSessionOptionsResult, 'models' | 'modelsKnown' | 'current'>

/** The rows a pick may name: the chat's own picker list, without the "not reported" placeholder. */
export function chatModelRows(
  options: Pick<AgentSessionOptionsResult, 'models' | 'modelsKnown'>
): AgentSessionModelOption[] {
  return options.modelsKnown === false ? [] : options.models.filter((row) => row.id !== '')
}

export function modelEffortLevels(row: AgentSessionModelOption): string[] {
  return row.effortsKnown === false ? [] : structuredModelEfforts(row).map((choice) => choice.value)
}

function refuse(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function requireRow(
  rows: readonly AgentSessionModelOption[],
  id: string,
  where: string
): AgentSessionModelOption {
  const row = rows.find((entry) => entry.id === id)
  if (!row) {
    refuse(
      `Model ${id} is not offered ${where}. Choose one of: ${rows.map((entry) => entry.id).join(', ')}.`
    )
  }
  return row
}

function requireEffort(row: AgentSessionModelOption, effort: string): void {
  const levels = modelEffortLevels(row)
  if (!levels.includes(effort)) {
    refuse(
      row.effortsKnown === false
        ? `Orca hasn't listed model ${row.id}'s effort levels yet. Open the chat's model picker in Orca, or try again in a moment.`
        : levels.length === 0
          ? `Model ${row.id} offers no effort levels here; leave out --effort.`
          : `Effort ${effort} is not offered for model ${row.id}. Choose one of: ${levels.join(', ')}.`
    )
  }
}

/** Whether the chat's own list leaves the pick's model, or that model's effort levels, unknown. */
export function chatListLacksPick(options: ChatOptions, pick: ChatModelPick): boolean {
  const rows = chatModelRows(options)
  const id = pick.model ?? options.current.model ?? rows.find((row) => row.isDefault)?.id
  const row = rows.find((entry) => entry.id === id)
  return !row || row.effortsKnown === false
}

/** The chat's rows completed from the agent's finished listing, as the composer's picker does: models
 *  the chat's list lacks, and effort levels it has not reported. */
export function withListedRows(
  rows: readonly AgentSessionModelOption[],
  listing: readonly AgentSessionModelOption[]
): AgentSessionModelOption[] {
  const listed = new Map(listing.map((row) => [row.id, row]))
  const own = new Set(rows.map((row) => row.id))
  return [
    ...rows.map((row) => {
      const known = listed.get(row.id)
      if (row.effortsKnown !== false || !known || known.effortsKnown === false) {
        return row
      }
      const { effortsKnown: _unknown, chatEfforts: _unreported, ...rest } = row
      return {
        ...rest,
        efforts: known.efforts,
        ...(known.chatEfforts ? { chatEfforts: known.chatEfforts } : {})
      }
    }),
    ...listing.filter((row) => !own.has(row.id))
  ]
}

/** A same-agent change as `agentSession.setOption` writes: only the keys given, model first, and
 *  never a kept effort the new model doesn't offer, so one chat's pick can't carry a stale level. */
export function planChatOptionWrites(
  options: ChatOptions,
  pick: ChatModelPick,
  listing: readonly AgentSessionModelOption[] = []
): ChatOptionWrite[] {
  const rows = withListedRows(chatModelRows(options), listing)
  if (rows.length === 0) {
    throw new RuntimeClientError(
      'model_catalog_unavailable',
      "Orca doesn't have this chat's model list yet. Open the chat in Orca, or try again in a moment."
    )
  }
  const { current } = options
  const defaulted = current.defaulted ?? []
  const modelId = pick.model ?? current.model ?? rows.find((row) => row.isDefault)?.id
  if (!modelId) {
    refuse("Orca can't tell which model this chat runs. Pass --model together with --effort.")
  }
  const row = requireRow(rows, modelId, 'in this chat')
  if (pick.effort !== undefined) {
    requireEffort(row, pick.effort)
  } else if (
    pick.model !== undefined &&
    current.effort !== undefined &&
    !defaulted.includes('effort')
  ) {
    const levels = modelEffortLevels(row)
    if (levels.length > 0 && !levels.includes(current.effort)) {
      refuse(
        `This chat's effort ${current.effort} is not offered for model ${row.id}. Pass --effort with one of: ${levels.join(', ')}.`
      )
    }
  }
  const writes: ChatOptionWrite[] = []
  if (pick.model !== undefined && (pick.model !== current.model || defaulted.includes('model'))) {
    writes.push({ key: 'model', value: pick.model })
  }
  // After a model write the effort is written again, since a provider may reset it per model.
  if (
    pick.effort !== undefined &&
    (writes.length > 0 || pick.effort !== current.effort || defaulted.includes('effort'))
  ) {
    writes.push({ key: 'effort', value: pick.effort })
  }
  return writes
}

/** The options a switch to another agent carries, checked against that agent's finished listing. */
export function planAgentSwitchOptions(
  agent: string,
  listing: readonly AgentSessionModelOption[],
  pick: ChatModelPick
): Record<string, string> | undefined {
  if (pick.model === undefined && pick.effort === undefined) {
    return undefined
  }
  const modelId = pick.model ?? listing.find((row) => row.isDefault)?.id
  if (!modelId) {
    refuse(`${agent} names no default model here. Pass --model together with --effort.`)
  }
  const row = requireRow(listing, modelId, `for ${agent} in this chat's workspace`)
  if (pick.effort !== undefined) {
    requireEffort(row, pick.effort)
  }
  return {
    ...(pick.model !== undefined ? { model: pick.model } : {}),
    ...(pick.effort !== undefined ? { effort: pick.effort } : {})
  }
}
