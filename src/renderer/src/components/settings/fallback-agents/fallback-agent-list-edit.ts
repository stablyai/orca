// Edits to an ordered fallback list; every result is a list the host would save as is.
import {
  FALLBACK_AGENT_CHOICES,
  FALLBACK_AGENTS_MAX,
  type FallbackAgentId
} from '#shared/settings/shared-fallback-agents'
import {
  fallbackEffortOffered,
  fallbackEntryKey,
  fallbackModelChoices,
  fallbackModelRefusalReason,
  normalizeFallbackEntryList,
  type FallbackModelRefusalReason,
  type FallbackAgentEntry
} from '#shared/settings/fallback-agent-entries'

type Entry = FallbackAgentEntry

/** `list` with the entry at `index` moved one place up (-1) or down (1); unchanged at either end. */
export function moveFallbackEntry(list: readonly Entry[], index: number, delta: -1 | 1): Entry[] {
  const to = index + delta
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) {
    return [...list]
  }
  const next = [...list]
  ;[next[index], next[to]] = [next[to]!, next[index]!]
  return next
}

/** The entry adding `agent` makes: its default model, else the first listed model not yet used. */
function newEntryFor(list: readonly Entry[], agent: FallbackAgentId): Entry | null {
  const used = new Set(list.map(fallbackEntryKey))
  const candidates: Entry[] = [
    { agent },
    ...fallbackModelChoices(agent).map((model) => ({ agent, model: model.id }))
  ]
  return candidates.find((entry) => !used.has(fallbackEntryKey(entry))) ?? null
}

/** `list` with `agent` last, on a model the list does not have yet; unchanged when full. `hidden`
 *  counts saved entries the editor does not show, which the save keeps after `list`. */
export function addFallbackEntry(
  list: readonly Entry[],
  agent: FallbackAgentId,
  hidden = 0
): Entry[] {
  const entry = list.length + hidden < FALLBACK_AGENTS_MAX ? newEntryFor(list, agent) : null
  return entry ? normalizeFallbackEntryList([...list, entry]) : [...list]
}

export function removeFallbackEntry(list: readonly Entry[], index: number): Entry[] {
  return list.filter((_, at) => at !== index)
}

/** The entry at `index` on `model` (undefined: the default). Its effort stays only where the new
 *  model offers it; a change that would repeat another entry is refused. */
export function setFallbackEntryModel(
  list: readonly Entry[],
  index: number,
  model: string | undefined
): Entry[] {
  const entry = list[index]
  if (!entry) {
    return [...list]
  }
  const effort =
    model && entry.effort && fallbackEffortOffered(entry.agent, model, entry.effort)
      ? entry.effort
      : undefined
  return replaceEntry(list, index, {
    agent: entry.agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  })
}

/** The entry at `index` on `effort` (undefined: the model's default). */
export function setFallbackEntryEffort(
  list: readonly Entry[],
  index: number,
  effort: string | undefined
): Entry[] {
  const entry = list[index]
  if (!entry?.model) {
    return [...list]
  }
  return replaceEntry(list, index, {
    agent: entry.agent,
    model: entry.model,
    ...(effort ? { effort } : {})
  })
}

/** Whether picking `choice` for the entry at `index` would repeat another entry, which the list
 *  refuses: the picker offers it disabled. */
export function fallbackChoiceRepeats(
  list: readonly Entry[],
  index: number,
  choice: { model: string | undefined } | { effort: string | undefined }
): boolean {
  const entry = list[index]
  if (!entry) {
    return false
  }
  if ('model' in choice) {
    return (
      choice.model !== entry.model &&
      setFallbackEntryModel(list, index, choice.model)[index]?.model !== choice.model
    )
  }
  return (
    choice.effort !== entry.effort &&
    setFallbackEntryEffort(list, index, choice.effort)[index]?.effort !== choice.effort
  )
}

function replaceEntry(list: readonly Entry[], index: number, entry: Entry): Entry[] {
  const key = fallbackEntryKey(entry)
  if (list.some((other, at) => at !== index && fallbackEntryKey(other) === key)) {
    return [...list]
  }
  return list.map((other, at) => (at === index ? entry : other))
}

/** The agents the Add menu offers: none once the list is full, and only agents with a model the
 *  list does not have yet. */
export function addableFallbackAgents(
  list: readonly Entry[],
  hidden = 0,
  choices: readonly FallbackAgentId[] = FALLBACK_AGENT_CHOICES
): FallbackAgentId[] {
  return list.length + hidden >= FALLBACK_AGENTS_MAX
    ? []
    : choices.filter((agent) => newEntryFor(list, agent) !== null)
}

export type FallbackModelChoice = { id: string; label: string }

/** A row's model menu after Default: the catalog's models, then the models the agent's host lists
 *  that the catalog lacks, then a saved model neither lists. The catalog's label wins, and a listed
 *  model the host would refuse is left out. */
export function fallbackRowModelChoices(
  entry: Entry,
  discovered: readonly FallbackModelChoice[] = []
): FallbackModelChoice[] {
  const choices = fallbackModelChoices(entry.agent)
  const add = (choice: FallbackModelChoice): void => {
    if (!choices.some((known) => known.id === choice.id)) {
      choices.push(choice)
    }
  }
  for (const model of discovered) {
    if (model.id && !fallbackModelRefusalReason(entry.agent, model.id)) {
      add({ id: model.id, label: model.label || model.id })
    }
  }
  if (entry.model) {
    add({ id: entry.model, label: entry.model })
  }
  return choices
}

export type FallbackCustomModelRefusal = FallbackModelRefusalReason | 'empty' | 'repeat'

/** Why the row at `index` cannot take the typed model `raw`, by the rules the host saves with;
 *  null when it can. */
export function fallbackCustomModelRefusal(
  list: readonly Entry[],
  index: number,
  raw: string
): FallbackCustomModelRefusal | null {
  const entry = list[index]
  const model = raw.trim()
  if (!entry || !model) {
    return 'empty'
  }
  const reason = fallbackModelRefusalReason(entry.agent, model)
  if (reason) {
    return reason
  }
  return fallbackChoiceRepeats(list, index, { model }) ? 'repeat' : null
}

/** Agent names an edit wrote on host `scope`, over the `stale` names read before that write. */
export type WrittenFallbackNames = { scope: string; stale: string; names: string[] }

/** The written names while the host's names read still shows the stale ones; undefined once that
 *  read brings a change or the host changes, so a later read that matches the stale names again
 *  (another app removed the agent) shows that read instead of bringing the written names back. */
export function pendingWrittenFallbackNames(
  written: WrittenFallbackNames | undefined,
  scope: string,
  readNames: readonly string[]
): WrittenFallbackNames | undefined {
  return written?.scope === scope && written.stale === JSON.stringify(readNames)
    ? written
    : undefined
}
