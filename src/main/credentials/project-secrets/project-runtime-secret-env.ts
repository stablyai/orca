import { isAllowedProjectEnvName } from '#shared/project/project-env-names'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'

export function mergeSecretDeclarations(
  projectDeclarations: readonly ProjectSecretDeclaration[] | undefined,
  yamlDeclarations: readonly ProjectSecretDeclaration[] | undefined
): ProjectSecretDeclaration[] {
  const byName = new Map<string, ProjectSecretDeclaration>()
  for (const decl of yamlDeclarations ?? []) {
    if (!isAllowedProjectEnvName(decl.name)) {
      continue
    }
    byName.set(decl.name, decl)
  }
  for (const decl of projectDeclarations ?? []) {
    if (!isAllowedProjectEnvName(decl.name)) {
      continue
    }
    const existing = byName.get(decl.name)
    byName.set(decl.name, {
      ...existing,
      ...decl,
      required: Boolean(existing?.required || decl.required)
    })
  }
  return [...byName.values()]
}
