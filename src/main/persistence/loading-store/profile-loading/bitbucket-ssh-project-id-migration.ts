import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Project } from '../../../../shared/project/project-types'
import type { ProjectConfig } from '../../../../shared/project/project-config-types'
import {
  foldBitbucketSshProjectId,
  foldBitbucketSshRemoteKey
} from '../../../../shared/project/host-setup/bitbucket-host-fold'

// The user state identity succession carries from a predecessor row.
const PROJECT_USER_STATE_KEYS = [
  'shortCode',
  'members',
  'cloudTarget',
  'localWindowsRuntimePreference',
  'configUpdatedAt'
] as const

/** When SSH and HTTPS clones both had projects, succession keeps only the bitbucket.org row and drops
 * the SSH row; give it the SSH row's settings it lacks. Where both set a field, bitbucket.org wins. */
function fillFoldedProjectRows(projects: Project[]): boolean {
  const byId = new Map(projects.map((project) => [project.id, project]))
  let changed = false
  for (const project of projects) {
    const target = byId.get(foldBitbucketSshProjectId(project.id))
    if (!target || target === project) {
      continue
    }
    for (const key of PROJECT_USER_STATE_KEYS) {
      if (target[key] === undefined && project[key] !== undefined) {
        Object.assign(target, { [key]: project[key] })
        changed = true
      }
    }
    // Config is filled per field: env vars, secrets, MCP servers and skills are independent settings.
    const missing = Object.entries(project.config ?? {}).filter(
      ([key]) => target.config?.[key as keyof ProjectConfig] === undefined
    )
    if (missing.length > 0) {
      target.config = Object.assign({}, target.config, Object.fromEntries(missing))
      changed = true
    }
  }
  return changed
}

/** Re-key profiles saved while ssh.bitbucket.org remotes keyed their own project, so the catalog and
 * bot bindings move together instead of waiting for the next remote probe. Idempotent. */
export function migrateBitbucketSshProjectIds(
  state: Pick<PersistedState, 'repos' | 'projects' | 'bots' | 'botsNewerAgents'>
): boolean {
  let changed = fillFoldedProjectRows(state.projects)
  for (const repo of state.repos) {
    const identity = repo.gitRemoteIdentity
    if (!identity) {
      continue
    }
    const canonicalKey = foldBitbucketSshRemoteKey(identity.canonicalKey)
    if (canonicalKey !== identity.canonicalKey) {
      repo.gitRemoteIdentity = { ...identity, canonicalKey }
      changed = true
    }
  }
  for (const bot of [...(state.bots ?? []), ...(state.botsNewerAgents ?? [])]) {
    const projectId = bot.projectId ? foldBitbucketSshProjectId(bot.projectId) : bot.projectId
    if (projectId !== bot.projectId) {
      bot.projectId = projectId
      changed = true
    }
  }
  return changed
}
