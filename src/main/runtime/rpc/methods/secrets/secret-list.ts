// secrets.list: names and "has a value" for the agent, never a value (projects on Orca Cloud, D3).
// Names that have a value come from the Cloud session env's names; declared names from the project
// that owns the worktree's repo. Agent keys and Orca's own names are left out: they are not the
// project's variables, and the agent gets those from its sign-in.
import {
  SECRETS_LIST_METHOD,
  SecretsListParamsSchema,
  type SecretListEntry,
  type SecretsListResult
} from '../../../../../shared/secret-list-contract'
import { secretRequestNameRefusal } from '../../../../../shared/secret-request-names'
import type { ProjectSecretDeclaration } from '../../../../../shared/project/project-config-types'
import type { Project } from '../../../../../shared/project/project-types'
import { projectMatchesRepo } from '../../../../../shared/project/project-repo-match'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { isCloudWorkspaceOrcad, readSessionEnvNames } from '../../../secrets/session-env-names'
import { defineMethod, notShared } from '../../core'

/** Names an agent may see listed: the same rule as a request (not reserved, not an agent credential). */
function listable(name: string): boolean {
  return secretRequestNameRefusal(name) === null
}

/** The declarations of the one project owning the repo; none when zero or several do. */
export function declarationsForRepo(
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds' | 'members' | 'config'>[],
  repoId: string | null
): ProjectSecretDeclaration[] {
  if (!repoId) {
    return []
  }
  const owners = projects.filter(
    (project) =>
      projectMatchesRepo(project, repoId) ||
      (project.members ?? []).some((member) => member.repoId === repoId)
  )
  return owners.length === 1 ? (owners[0]?.config?.secretDeclarations ?? []) : []
}

export function secretList(
  declarations: readonly ProjectSecretDeclaration[],
  sessionNames: ReadonlySet<string>
): SecretListEntry[] {
  const byName = new Map<string, SecretListEntry>()
  for (const decl of declarations) {
    if (!listable(decl.name)) {
      continue
    }
    byName.set(decl.name, {
      name: decl.name,
      hasValue: sessionNames.has(decl.name),
      declared: true,
      required: decl.required !== false,
      ...(decl.description ? { description: decl.description.slice(0, 500) } : {})
    })
  }
  for (const name of sessionNames) {
    if (!byName.has(name) && listable(name)) {
      byName.set(name, { name, hasValue: true, declared: false, required: false })
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export const SECRET_LIST_METHODS = [
  defineMethod({
    name: SECRETS_LIST_METHOD,
    ...notShared('workspace'),
    params: SecretsListParamsSchema,
    handler: async (params, ctx): Promise<SecretsListResult> => {
      const cloud = isCloudWorkspaceOrcad()
      const sessionNames = cloud ? await readSessionEnvNames() : new Set<string>()
      const worktreeId =
        params.worktreeId && (await ctx.runtime.isKnownWorktree(params.worktreeId))
          ? params.worktreeId
          : null
      const repoId = worktreeId ? getRepoIdFromWorktreeId(worktreeId) : null
      const declarations = declarationsForRepo(ctx.runtime.listProjects(), repoId)
      return { secrets: secretList(declarations, sessionNames), cloud }
    }
  })
]
