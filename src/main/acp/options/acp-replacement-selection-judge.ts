// How a chat's kept model and effort read against a replaced backend's live listing, and what the
// agent reports running after they were written (acp-replacement-selection acts on both).
import type { AgentSessionSelectionPart } from '../../../shared/agent-session/failures/agent-session-selection'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

/** What the chat should keep running: its saved pick, or the model it last ran on. */
export type ReplacementSelectionIntent = { model: string; effort?: string }

/** A concrete leveled id (`family-high`, `family:high`) as the listed family and its level. */
export type LevelModelId = (modelId: string) => { family: string; level: string } | null

type ListedModel = Pick<AgentSessionModelOption, 'id' | 'label' | 'efforts' | 'effortsKnown'>

export type ReplacementSelectionJudgement =
  /** Listed: write this listed model and effort, then read back. */
  | { kind: 'apply'; model: string; effort?: string; label: string; effortLabel?: string }
  /** No inventory to judge by: write the intent as is, then read back. */
  | { kind: 'unknown' }
  /** The listing proves the part is not offered. */
  | {
      kind: 'unavailable'
      which: AgentSessionSelectionPart
      label: string
      effortLabel?: string
    }

/** An effort as the listing names it ("High"), from its model or any model listing the same value. */
export function effortLabelOf(
  listed: readonly ListedModel[],
  entry: ListedModel | undefined,
  effort: string
): string {
  const named = (model: ListedModel | undefined) =>
    model?.efforts.find(({ value }) => value === effort)?.label
  // An effort no model lists starts the sentence, so its value is capitalized as the label.
  return (
    named(entry) ??
    listed.map(named).find((label) => label !== undefined) ??
    effort.charAt(0).toUpperCase() + effort.slice(1)
  )
}

/** Judged on the live listing: the model first, then its effort. A model the listing names itself
 *  is listed as is, never re-read as a leveled family. */
export function judgeReplacementSelection(
  intent: ReplacementSelectionIntent,
  listed: readonly ListedModel[],
  levelModelId: LevelModelId | undefined
): ReplacementSelectionJudgement {
  if (listed.length === 0) {
    return { kind: 'unknown' }
  }
  const direct = listed.find((model) => model.id === intent.model)
  const parsed = direct ? null : (levelModelId?.(intent.model) ?? null)
  const entry = direct ?? (parsed ? listed.find((model) => model.id === parsed.family) : undefined)
  const effort = intent.effort ?? parsed?.level
  const effortLabel = effort === undefined ? undefined : effortLabelOf(listed, entry, effort)
  if (!entry) {
    return {
      kind: 'unavailable',
      which: 'model',
      label: intent.model,
      ...(effortLabel ? { effortLabel } : {})
    }
  }
  const offered = entry.efforts.map(({ value }) => value)
  const apply = {
    kind: 'apply' as const,
    model: entry.id,
    label: entry.label,
    ...(effort ? { effort } : {}),
    ...(effortLabel ? { effortLabel } : {})
  }
  // An effort list the agent did not report proves nothing; the read-back decides.
  if (effort === undefined || entry.effortsKnown === false || offered.length === 0) {
    return apply
  }
  return offered.includes(effort)
    ? apply
    : {
        kind: 'unavailable',
        which: 'effort',
        label: entry.label,
        ...(effortLabel ? { effortLabel } : {})
      }
}

export type ReplacementReadBack =
  | { kind: 'confirmed' }
  | { kind: 'unconfirmed' }
  | { kind: 'mismatch'; which: AgentSessionSelectionPart }

/** The running model and effort, as the session reports them, against what was written. */
export function readBackReplacementSelection(
  expected: ReplacementSelectionIntent,
  current: { model?: string; effort?: string },
  levelModelId: LevelModelId | undefined
): ReplacementReadBack {
  if (!current.model) {
    return { kind: 'unconfirmed' }
  }
  const parsed = current.model === expected.model ? null : levelModelId?.(expected.model)
  const model = parsed ? parsed.family : expected.model
  const effort = expected.effort ?? parsed?.level
  if (current.model !== model) {
    return { kind: 'mismatch', which: 'model' }
  }
  if (effort === undefined) {
    return { kind: 'confirmed' }
  }
  if (current.effort === undefined) {
    return { kind: 'unconfirmed' }
  }
  return current.effort === effort ? { kind: 'confirmed' } : { kind: 'mismatch', which: 'effort' }
}
