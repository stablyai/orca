import { BOT_MAX_BOUND_PROJECTS, BOT_MAX_PROJECT_SECRET_GRANTS } from '#shared/bot-types'
import type { ProjectSecretDeclaration } from '#shared/project/project-config-types'

type BotProjectBindingRow<Project> =
  | { kind: 'project'; id: string; project: Project }
  | { kind: 'missing'; id: string }

/** True only when no Project binding exists; an unresolved bound id still counts as bound. */
export function botProjectBindingIsStandalone(boundIds: readonly string[]): boolean {
  return boundIds.length === 0
}

/** Bound Project rows in saved order, keeping unresolved ids so they can be removed on their own. */
export function botProjectBindingRows<Project extends { id: string }>(
  boundIds: readonly string[],
  projects: readonly Project[]
): BotProjectBindingRow<Project>[] {
  return boundIds.map((id) => {
    const project = projects.find((entry) => entry.id === id)
    return project ? { kind: 'project', id, project } : { kind: 'missing', id }
  })
}

/** Toggle one bound Project; hosts without multi-Project support replace the single binding. */
export function toggleBotProjectBinding(
  boundIds: readonly string[],
  projectId: string,
  multiSupported: boolean
): string[] {
  if (boundIds.includes(projectId)) {
    return boundIds.filter((id) => id !== projectId)
  }
  if (!multiSupported) {
    return [projectId]
  }
  return boundIds.length >= BOT_MAX_BOUND_PROJECTS ? [...boundIds] : [...boundIds, projectId]
}

/** Union of declared secrets across the resolved bound Projects, first declaration wins per name. */
export function botProjectDeclaredSecrets(
  projects: readonly { config?: { secretDeclarations?: readonly ProjectSecretDeclaration[] } }[]
): Map<string, ProjectSecretDeclaration> {
  const secrets = new Map<string, ProjectSecretDeclaration>()
  for (const project of projects) {
    for (const decl of project.config?.secretDeclarations ?? []) {
      if (!secrets.has(decl.name)) {
        secrets.set(decl.name, decl)
      }
    }
  }
  return secrets
}

/** Whether a secret's switch is off because the bot already holds its whole grant limit. */
export function botProjectSecretGrantAtLimit(
  grantedNames: ReadonlySet<string>,
  name: string
): boolean {
  return !grantedNames.has(name) && grantedNames.size >= BOT_MAX_PROJECT_SECRET_GRANTS
}
