import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { upsertProjectKeepingLocalName } from '../../../../shared/project/catalog/project-compatibility-merge'

/**
 * Orca Cloud: a remote host's setup (an Orca Cloud sandbox, a runtime server) returns its own project row.
 * Upstream's upsertProjectKeepingLocalName keeps this computer's name for it; the badge colour and the local
 * Windows runtime choice also belong to this computer's project, so a remote setup must not replace them.
 */
export function keepLocalProjectChoices(
  before: readonly Project[],
  after: Project[],
  projectId: string,
  remoteHost: boolean
): Project[] {
  const existing = remoteHost ? before.find((entry) => entry.id === projectId) : undefined
  if (!existing) {
    return after
  }
  return after.map((entry) => {
    if (entry.id !== projectId) {
      return entry
    }
    const kept: Project = { ...entry, badgeColor: existing.badgeColor }
    if (existing.localWindowsRuntimePreference === undefined) {
      delete kept.localWindowsRuntimePreference
    } else {
      kept.localWindowsRuntimePreference = existing.localWindowsRuntimePreference
    }
    return kept
  })
}

/** Upstream's upsert, then this computer's colour and Windows runtime choice kept for a remote setup. */
export function upsertHostSetupProject(
  projects: readonly Project[],
  project: Project,
  repos: readonly Repo[],
  target: { kind: string }
): Project[] {
  return keepLocalProjectChoices(
    projects,
    upsertProjectKeepingLocalName(projects, project, repos),
    project.id,
    target.kind !== 'local'
  )
}
