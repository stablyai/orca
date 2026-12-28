// The models Orca's published list adds to Claude's own rows when its CLI can run them but is too old to list them.

import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  claudeModelVersion,
  compareVersions
} from '#shared/agent-session/options/model-catalog/legacy-agent-models'
import { baseModelId } from '#shared/agent-session/options/model-catalog/model-id-label'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { knownModelRequirements } from '../../agent-cli-update/agent-cli-model-requirements'
import { listedModels } from '../structured/launch/claude-structured-model-catalog'
import { wireClaudeModels } from '../structured/launch/claude-structured-catalog-listing'

// Bedrock, Vertex and gateways decorate or prefix the ids they run; Anthropic's own never do.
const FOREIGN_MODEL_ID = /[.:@/]/

/** One spelling per model: word order, release date and window ignored. */
function identity(id: string): { key: string; family: string; version: number[] } {
  const base = baseModelId(id)
  const { family, version } = claudeModelVersion(base) ?? { family: base, version: [] }
  return { key: [family, ...version].join(' '), family, version }
}

/** `cliVersion` is null when unknown; then a model with a minimum version stays out. */
export function withPublishedClaudeModels(
  listed: AgentSessionModelOption[],
  cliVersion: string | null
): AgentSessionModelOption[] {
  if (listed.some(({ resolvedModel }) => resolvedModel && FOREIGN_MODEL_ID.test(resolvedModel))) {
    return listed
  }
  const reaches = (version: string) =>
    cliVersion !== null && compareAppVersions(cliVersion, version) >= 0
  const rows = listed.map((row) => ({ row, ...identity(row.resolvedModel || row.id) }))
  const known = new Set(rows.map(({ key }) => key))
  const newest = new Map<string, (typeof rows)[number]>()
  for (const own of rows) {
    if (compareVersions(own.version, newest.get(own.family)?.version ?? []) > 0) {
      newest.set(own.family, own)
    }
  }
  const added = new Map<string, AgentSessionModelOption[]>()
  const candidates = knownModelRequirements()
    .models.filter(({ agent }) => agent === 'claude')
    .map((model) => ({ model, ...identity(model.id) }))
    .sort((a, b) => compareVersions(b.version, a.version))
  for (const { model, key, family, version } of candidates) {
    const { id, name, runsFrom, listedFrom, section, efforts } = model
    const follows = newest.get(family)
    if (
      // A bare family name doesn't say which model it runs, so it may already be this one.
      known.has(key) ||
      known.has(family) ||
      (runsFrom && !reaches(runsFrom)) ||
      // A CLI that knows the model left it out for a reason.
      (listedFrom && reaches(listedFrom)) ||
      (follows ? compareVersions(version, follows.version) <= 0 : section !== 'main')
    ) {
      continue
    }
    known.add(key)
    const menu = efforts?.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {}
    // Read as the CLI would have listed it, so both kinds of row offer the same choices.
    const option = wireClaudeModels(
      listedModels({ models: [{ value: id, displayName: name, ...menu }] })
    )
    added.set(family, [...(added.get(family) ?? []), ...option])
  }
  // Newest first, directly above the row they follow; a family the CLI lacks goes last.
  return [
    ...rows.flatMap((own) => [
      ...((newest.get(own.family) === own && added.get(own.family)) || []),
      own.row
    ]),
    ...[...added].flatMap(([family, options]) => (newest.has(family) ? [] : options))
  ]
}
