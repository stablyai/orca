// What Orca's published model list adds to one listing: rows its CLI omits, and models it is too old for.

import type { AgentSessionModelVersionFloors } from '#shared/agent-session/agent-session-model-catalog-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
import * as claudeIds from '#shared/agent-session/options/model-catalog/legacy-agent-models'
import { baseModelId } from '#shared/agent-session/options/model-catalog/model-id-label'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { groupedBy } from '#shared/collections/grouped-by'
import * as requirements from '../../agent-cli-update/agent-cli-model-requirements'
import { listedModels } from '../../claude/structured/launch/claude-structured-model-catalog'
import { wireClaudeModels } from '../../claude/structured/launch/claude-structured-catalog-listing'

/** What a listing showed about the program and login that made it; it lives and dies with that listing. */
export type AgentModelListingProof = {
  cliVersion?: string
  /** The person's own install, so a picker may name the version it lacks. */
  ownProgram?: boolean
  /** Models the listing itself refused. */
  disabled?: string[]
}
export type PublishedAgentModels = {
  models: AgentSessionModelOption[]
  versionFloors?: AgentSessionModelVersionFloors
}
type PublishedList = requirements.AgentCliModelRequirementList

/** One spelling per model: word order, release date, window and casing ignored. */
function identity(id: string): { key: string; family?: string; version: number[] } {
  const base = baseModelId(id)
  const own = claudeIds.claudeModelVersion(base)
  return own ? { key: `${own.family} ${own.version}`, ...own } : { key: base, version: [] }
}

// Read as the CLI would have listed it, so both kinds of row offer the same choices.
function optionFor({ id, name, efforts }: PublishedList['models'][number]) {
  const menu = efforts?.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {}
  return wireClaudeModels(listedModels({ models: [{ value: id, displayName: name, ...menu }] }))[0]
}

function build(
  agent: string,
  listed: AgentSessionModelOption[],
  { cliVersion, ownProgram, disabled }: AgentModelListingProof,
  published: PublishedList
): PublishedAgentModels {
  let end = listed.length
  const known = new Set<string>()
  const newest = new Map<string, { version: number[]; index: number }>()
  listed.forEach((row, index) => {
    const { key, family, version } = identity(row.resolvedModel || row.id)
    known.add(key)
    const standing = family && newest.get(family)
    if (family && (!standing || claudeIds.compareVersions(version, standing.version) > 0)) {
      newest.set(family, { version, index })
    }
  })
  const refused = new Set(disabled?.map((id) => identity(id).key))
  const floors: AgentSessionModelVersionFloors['models'] = []
  const menus: AgentSessionModelOption[] = []
  const added: { index: number; version: number[]; option: AgentSessionModelOption }[] = []
  for (const model of published.models) {
    const { id, name, runsFrom, section } = model
    if (model.agent !== agent || runsFrom === undefined) {
      continue
    }
    const { key, family = key, version } = identity(id)
    const met = !runsFrom || (cliVersion && compareAppVersions(cliVersion, runsFrom) >= 0)
    if (known.has(key)) {
      if (met && model.efforts?.length) {
        menus.push(optionFor(model))
      }
    } else if (known.has(family) || refused.has(family) || refused.has(key)) {
      // A bare family name doesn't say which model it runs, so it may already be this one.
      continue
    } else if (!met) {
      if (ownProgram && cliVersion && model.current) {
        floors.push({ id, name, minVersion: runsFrom })
      }
    } else if (family === model.family) {
      const follows =
        newest.get(family) ?? (section === 'main' ? { version: [0], index: end++ } : undefined)
      if (follows && claudeIds.compareVersions(version, follows.version) > 0) {
        known.add(key)
        newest.set(family, follows)
        added.push({ index: follows.index, version, option: optionFor(model) })
      }
    }
  }
  // Newest first, directly above the row they follow; a family the CLI lacks goes last.
  added.sort((a, b) => claudeIds.compareVersions(b.version, a.version))
  const above = groupedBy(added, ({ index }) => index)
  const rows = menus.length ? fillUnknownModelEfforts(listed, menus) : listed
  return {
    models: Array.from({ length: end }, (_, index) => [
      ...(above.get(index) ?? []).map(({ option }) => option),
      ...rows.slice(index, index + 1)
    ]).flat(),
    ...(cliVersion && floors.length ? { versionFloors: { cliVersion, models: floors } } : {})
  }
}

type Built = {
  listed: AgentSessionModelOption[]
  published: PublishedList
  is: PublishedAgentModels
}
const built = new WeakMap<AgentModelListingProof, Built>()

/** Built once per listing and published list; every answer until either changes shares it. */
export function publishedAgentModels(
  agent: string,
  listed: AgentSessionModelOption[],
  proof: AgentModelListingProof
): PublishedAgentModels {
  const published = requirements.knownModelRequirements()
  let held = built.get(proof)
  if (held?.listed !== listed || held.published !== published) {
    held = { listed, published, is: build(agent, listed, proof, published) }
    built.set(proof, held)
  }
  return held.is
}
