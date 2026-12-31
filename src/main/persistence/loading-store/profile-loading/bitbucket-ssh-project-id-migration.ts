import { isDeepStrictEqual } from 'node:util'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { Project } from '#shared/project/project-types'
import {
  foldLegacyRemoteProjectId,
  foldLegacyRemoteKey
} from '#shared/project/host-setup/legacy-remote-key-fold'

// The user state identity succession carries from a predecessor row.
const PROJECT_USER_STATE_KEYS = [
  'shortCode',
  'members',
  'cloudTarget',
  'localWindowsRuntimePreference',
  'configUpdatedAt'
] as const

/** Give `target` the settings only `source` has; fields `target` already sets win. */
function fillMissingSettings(target: Project, source: Project): boolean {
  let changed = false
  const targetConnectors = target.config?.secretConnectors
  const sourceConnector = source.config?.secretConnectors?.infisical
  for (const key of PROJECT_USER_STATE_KEYS) {
    if (target[key] === undefined && source[key] !== undefined) {
      Object.assign(target, { [key]: source[key] })
      changed = true
    }
  }
  // Config is filled per field: env vars, secrets, MCP servers and skills are independent settings.
  const config = { ...source.config, ...target.config }
  if (
    targetConnectors === undefined &&
    target.infisicalConnectorRevision !== undefined &&
    config.secretConnectors?.infisical !== undefined
  ) {
    const secretConnectors = { ...config.secretConnectors }
    delete secretConnectors.infisical
    config.secretConnectors = secretConnectors
  }
  if (Object.keys(config).length > Object.keys(target.config ?? {}).length) {
    target.config = config
    changed = true
  }
  if (
    source.infisicalConnectorRevision !== undefined &&
    target.infisicalConnectorRevision === undefined &&
    (targetConnectors === undefined ||
      isDeepStrictEqual(targetConnectors.infisical, sourceConnector))
  ) {
    const connectors = { ...target.config?.secretConnectors }
    if (sourceConnector) {
      connectors.infisical = sourceConnector
    } else {
      delete connectors.infisical
    }
    target.config = { ...target.config, secretConnectors: connectors }
    target.infisicalConnectorRevision = source.infisicalConnectorRevision
    changed = true
  }
  return changed
}

/** Rows that fold to one id become one project and succession keeps only one of them. The row already
 * on that id takes what the legacy rows alone set. Without one, each legacy row takes what the
 * others set, so the row succession keeps loses nothing. Where rows conflict, the kept row wins. */
function fillFoldedProjectRows(projects: Project[]): boolean {
  const rowsByFoldedId = new Map<string, Project[]>()
  for (const project of projects) {
    const foldedId = foldLegacyRemoteProjectId(project.id)
    const rows = rowsByFoldedId.get(foldedId)
    if (rows) {
      rows.push(project)
    } else {
      rowsByFoldedId.set(foldedId, [project])
    }
  }
  let changed = false
  for (const [foldedId, rows] of rowsByFoldedId) {
    const canonical = rows.find((row) => row.id === foldedId)
    for (const target of canonical ? [canonical] : rows) {
      for (const source of rows) {
        if (source !== target && fillMissingSettings(target, source)) {
          changed = true
        }
      }
    }
  }
  return changed
}

/** Re-key profiles saved under legacy remote keys, so the catalog and bot bindings move together
 * instead of waiting for the next remote probe. Idempotent. */
export function migrateLegacyRemoteProjectIds(
  state: Pick<PersistedState, 'repos' | 'projects' | 'bots' | 'botsNewerAgents' | 'botsOverLimits'>
): boolean {
  let changed = fillFoldedProjectRows(state.projects)
  for (const repo of state.repos) {
    const identity = repo.gitRemoteIdentity
    if (!identity) {
      continue
    }
    const canonicalKey = foldLegacyRemoteKey(identity.canonicalKey)
    if (canonicalKey !== identity.canonicalKey) {
      repo.gitRemoteIdentity = { ...identity, canonicalKey }
      changed = true
    }
  }
  for (const bot of [
    ...(state.bots ?? []),
    ...(state.botsNewerAgents ?? []),
    ...(state.botsOverLimits ?? [])
  ]) {
    const projectId = bot.projectId ? foldLegacyRemoteProjectId(bot.projectId) : bot.projectId
    if (projectId !== bot.projectId) {
      bot.projectId = projectId
      changed = true
    }
  }
  return changed
}
