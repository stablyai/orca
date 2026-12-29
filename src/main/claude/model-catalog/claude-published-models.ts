// The models Orca's published list adds to Claude's own rows when its CLI can run them but is too old to list them.

import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  claudeModelVersion,
  compareVersions
} from '#shared/agent-session/options/model-catalog/legacy-agent-models'
import { baseModelId } from '#shared/agent-session/options/model-catalog/model-id-label'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import {
  knownModelRequirements,
  type PublishedModel
} from '../../agent-cli-update/agent-cli-model-requirements'
import { listedModels } from '../structured/launch/claude-structured-model-catalog'
import { wireClaudeModels } from '../structured/launch/claude-structured-catalog-listing'

// Bedrock, Vertex and gateways decorate or prefix the ids they run; Anthropic's own never do.
const FOREIGN_MODEL_ID = /[.:@/]/

// Read as the CLI would have listed it, so both kinds of row offer the same choices.
function optionFor(
  { id, name, efforts }: PublishedModel,
  ultracodeAtAnyLevel: boolean
): AgentSessionModelOption {
  const menu = efforts?.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {}
  return wireClaudeModels(
    listedModels({ models: [{ value: id, displayName: name, ...menu }] }),
    ultracodeAtAnyLevel
  )[0]
}

function withModels(listed: AgentSessionModelOption[], models: PublishedModel[]) {
  const foreign = (id?: string | null) => FOREIGN_MODEL_ID.test(id ?? '')
  if (listed.some(({ id, resolvedModel }) => foreign(id) || foreign(resolvedModel))) {
    return listed
  }
  const rows = listed.map((row) => {
    const base = baseModelId(row.resolvedModel || row.id)
    return { row, ...(claudeModelVersion(base) ?? { family: base, version: [] }) }
  })
  const taken = new Set(listed.map(({ id }) => id))
  const newest = new Map<string, (typeof rows)[number]>()
  for (const own of rows) {
    if (compareVersions(own.version, newest.get(own.family)?.version ?? []) > 0) {
      newest.set(own.family, own)
    }
  }
  // A bare family name doesn't say which model it runs, so it may already be the new one.
  const bare = new Set(rows.flatMap(({ family, version }) => (version.length ? [] : family)))
  const added = models.filter(({ id, family, version, section }) => {
    const follows = newest.get(family)
    const newer = follows ? compareVersions(version, follows.version) > 0 : section === 'main'
    // The file may spell one release in two ways.
    const release = [family, ...version].join(' ')
    return newer && !bare.has(family) && !taken.has(id) && !taken.has(release) && taken.add(release)
  })
  const byFamily = Map.groupBy(added, ({ family }) => family)
  const anyLevel = listed.some((row) => row.ultracodeAtAnyLevel)
  const option = (model: PublishedModel) => optionFor(model, anyLevel)
  // Directly above the row they follow; a family the CLI lacks goes last.
  return [
    ...rows.flatMap((own) => {
      const above = newest.get(own.family) === own ? byFamily.get(own.family) : undefined
      return [...(above ?? []).map(option), own.row]
    }),
    ...added.filter(({ family }) => !newest.has(family)).map(option)
  ]
}

/** Whether Orca's list names the model and this Claude is new enough to run it but older than the first to list it. */
export function isAddedClaudeModel(id: string, version: string | null): boolean {
  const row = knownModelRequirements().models.find((model) => model.id === baseModelId(id))
  return (
    row?.agent === 'claude' &&
    version !== null &&
    row.listedFrom !== undefined &&
    compareAppVersions(version, row.listedFrom) < 0 &&
    (row.runsFrom === null || compareAppVersions(version, row.runsFrom) >= 0)
  )
}

const built = new WeakMap<
  AgentSessionModelOption[],
  { from: PublishedModel[]; version: string | null; rows: AgentSessionModelOption[] }
>()

/** `version` is null when unknown; then a model with a minimum version stays out. */
export function withPublishedClaudeModels(
  listed: AgentSessionModelOption[],
  version: string | null
): AgentSessionModelOption[] {
  const from = knownModelRequirements().newestFirst
  const reaches = (needed: string) => version !== null && compareAppVersions(version, needed) >= 0
  // A CLI that knows a model left it out for a reason.
  const fits = ({ agent, runsFrom, listedFrom }: PublishedModel) =>
    agent === 'claude' && (!runsFrom || reaches(runsFrom)) && !(listedFrom && reaches(listedFrom))
  if (!from.some(fits)) {
    return listed
  }
  let held = built.get(listed)
  if (held?.from !== from || held.version !== version) {
    held = { from, version, rows: withModels(listed, from.filter(fits)) }
    built.set(listed, held)
  }
  return held.rows
}
