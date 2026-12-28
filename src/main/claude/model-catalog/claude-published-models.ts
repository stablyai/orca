// What Orca's published list adds to one Claude listing: rows its CLI omits, and models it is too old for.

import type { AgentSessionModelVersionFloors } from '#shared/agent-session/agent-session-model-catalog-wire'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
import {
  claudeModelVersion,
  compareVersions
} from '#shared/agent-session/options/model-catalog/legacy-agent-models'
import { baseModelId } from '#shared/agent-session/options/model-catalog/model-id-label'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import {
  knownModelRequirements,
  type AgentCliModelRequirementList
} from '../../agent-cli-update/agent-cli-model-requirements'
import { listedModels } from '../structured/launch/claude-structured-model-catalog'
import { wireClaudeModels } from '../structured/launch/claude-structured-catalog-listing'

/** What one answer showed of a personal login and the program that gave it. */
export type ClaudeListingProof = {
  cliVersion?: string
  /** Not Orca's copy, so a picker may name the version it lacks. */
  ownProgram: boolean
  disabled: string[]
}
type PublishedClaudeModels = {
  models: AgentSessionModelOption[]
  versionFloors?: AgentSessionModelVersionFloors
}

/** One spelling per model: word order, release date, window and casing ignored. */
function identity(id: string): { key: string; family: string; version: number[] } {
  const base = baseModelId(id)
  const { family, version } = claudeModelVersion(base) ?? { family: base, version: [] }
  return { key: [family, ...version].join(' '), family, version }
}

// Read as the CLI would have listed it, so both kinds of row offer the same choices.
function optionFor({ id, name, efforts }: AgentCliModelRequirementList['models'][number]) {
  const menu = efforts?.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {}
  return wireClaudeModels(listedModels({ models: [{ value: id, displayName: name, ...menu }] }))[0]
}

function build(
  listed: AgentSessionModelOption[],
  { cliVersion, ownProgram, disabled }: ClaudeListingProof,
  published: AgentCliModelRequirementList
): PublishedClaudeModels {
  const rows = listed.map((row) => ({ row, ...identity(row.resolvedModel || row.id) }))
  const known = new Set(rows.map(({ key }) => key))
  const lacksMenu = new Set(rows.flatMap((own) => (own.row.effortsKnown === false ? own.key : [])))
  const newest = new Map<string, (typeof rows)[number]>()
  for (const own of rows) {
    if (compareVersions(own.version, newest.get(own.family)?.version ?? []) > 0) {
      newest.set(own.family, own)
    }
  }
  const refused = new Set(disabled.map((id) => identity(id).key))
  const menus = new Map<string, AgentSessionModelOption>()
  const added = new Map<string, AgentSessionModelOption[]>()
  const floors: AgentSessionModelVersionFloors['models'] = []
  const candidates = published.models
    .filter(({ agent }) => agent === 'claude')
    .map((model) => ({ model, ...identity(model.id) }))
    .sort((a, b) => compareVersions(b.version, a.version))
  for (const { model, key, family, version } of candidates) {
    const { id, name, runsFrom, section } = model
    const met = !runsFrom || (cliVersion && compareAppVersions(cliVersion, runsFrom) >= 0)
    const follows = newest.get(family)
    if (known.has(key)) {
      if (met && lacksMenu.has(key)) {
        menus.set(key, optionFor(model))
      }
    } else if (known.has(family) || refused.has(family) || refused.has(key)) {
      // A bare family name doesn't say which model it runs, so it may already be this one.
      continue
    } else if (!met) {
      floors.push(...(ownProgram ? [{ id, name, minVersion: runsFrom }] : []))
    } else if (follows ? compareVersions(version, follows.version) > 0 : section === 'main') {
      known.add(key)
      const above = added.get(family) ?? []
      above.push(optionFor(model))
      added.set(family, above)
    }
  }
  return {
    // Newest first, directly above the row they follow; a family the CLI lacks goes last.
    models: [
      ...rows.flatMap((own) => {
        const menu = menus.get(own.key)
        const row = menu
          ? fillUnknownModelEfforts([own.row], [{ ...menu, id: own.row.id }])
          : own.row
        return [...((newest.get(own.family) === own && added.get(own.family)) || []), row].flat()
      }),
      ...[...added].flatMap(([family, options]) => (newest.has(family) ? [] : options))
    ],
    ...(cliVersion && floors.length ? { versionFloors: { cliVersion, models: floors } } : {})
  }
}

type Built = PublishedClaudeModels & { from: AgentSessionModelOption[]; with: object }
const built = new WeakMap<ClaudeListingProof, Built>()

/** Built once per answer and published list; every read until either changes shares it. */
export function publishedClaudeModels(
  listed: AgentSessionModelOption[],
  proof: ClaudeListingProof
): PublishedClaudeModels {
  const published = knownModelRequirements()
  let held = built.get(proof)
  if (held?.from !== listed || held.with !== published) {
    held = { from: listed, with: published, ...build(listed, proof, published) }
    built.set(proof, held)
  }
  return held
}

const ANY_LOGIN: ClaudeListingProof = { cliVersion: '9999.0.0', ownProgram: false, disabled: [] }

/** Whether some personal login could be missing a published model from these rows. */
export const lacksPublishedClaudeModel = (listed: AgentSessionModelOption[]): boolean =>
  publishedClaudeModels(listed, ANY_LOGIN).models.length > listed.length
