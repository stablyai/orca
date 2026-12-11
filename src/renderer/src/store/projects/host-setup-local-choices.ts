import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { upsertProjectKeepingLocalName } from '../../../../shared/project/catalog/project-compatibility-merge'

/**
 * Orca Cloud: a remote host's setup (an Orca Cloud sandbox, a runtime server) returns its own project row,
 * named after the host's checkout folder (e.g. "project"). Upstream's upsertProjectKeepingLocalName keeps the
 * name only when this computer has a checkout; a GitHub-only Orca Cloud project has none. The name, badge colour
 * and local Windows runtime choice belong to this computer's project, so a remote setup never replaces them.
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
    const kept: Project = {
      ...entry,
      displayName: existing.displayName,
      badgeColor: existing.badgeColor
    }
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
