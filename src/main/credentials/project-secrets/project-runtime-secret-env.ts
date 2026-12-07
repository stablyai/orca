import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import { isValidEnvironmentVariableName } from '../../../shared/shell/launch/environment-overlay'

const RESERVED_SECRET_ENV_EXACT = new Set([
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'TERM',
  'PWD',
  'OLDPWD',
  'TMPDIR',
  'NODE_OPTIONS',
  'NODE_PATH',
  'IFS',
  'ENV',
  'BASH_ENV',
  'PROMPT_COMMAND',
  'ZDOTDIR',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'PYTHONPATH',
  'RUBYOPT',
  'PERL5OPT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL'
])

const RESERVED_SECRET_ENV_PREFIXES = ['ORCA_', 'LD_', 'DYLD_', 'ELECTRON_', 'NPM_CONFIG_']

export function isAllowedProjectSecretEnvName(name: string): boolean {
  if (!isValidEnvironmentVariableName(name)) {
    return false
  }
  const upper = name.toUpperCase()
  if (RESERVED_SECRET_ENV_EXACT.has(upper)) {
    return false
  }
  return !RESERVED_SECRET_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
}

function mergeRawSecretDeclarations(
  projectDeclarations: readonly ProjectSecretDeclaration[] | undefined,
  yamlDeclarations: readonly ProjectSecretDeclaration[] | undefined
): ProjectSecretDeclaration[] {
  const byName = new Map<string, ProjectSecretDeclaration>()
  for (const decl of yamlDeclarations ?? []) {
    byName.set(decl.name, decl)
  }
  for (const decl of projectDeclarations ?? []) {
    const existing = byName.get(decl.name)
    byName.set(decl.name, {
      ...existing,
      ...decl,
      required: existing ? existing.required !== false || decl.required !== false : decl.required
    })
  }
  return [...byName.values()]
}

export type YamlSecretDeclarationPartition = {
  allowed?: readonly ProjectSecretDeclaration[]
  disallowed?: readonly ProjectSecretDeclaration[]
}

export function partitionSecretDeclarations(
  projectDeclarations: readonly ProjectSecretDeclaration[] | undefined,
  yamlDeclarations: YamlSecretDeclarationPartition | undefined
): { allowed: ProjectSecretDeclaration[]; disallowed: ProjectSecretDeclaration[] } {
  const yamlAllowed = yamlDeclarations?.allowed ?? []
  const yamlDisallowed = yamlDeclarations?.disallowed ?? []
  const yamlDisallowedNames = new Set(yamlDisallowed.map((decl) => decl.name))
  const allowed: ProjectSecretDeclaration[] = []
  const disallowed: ProjectSecretDeclaration[] = []
  for (const decl of mergeRawSecretDeclarations(projectDeclarations, [
    ...yamlAllowed,
    ...yamlDisallowed
  ])) {
    if (!yamlDisallowedNames.has(decl.name) && isAllowedProjectSecretEnvName(decl.name)) {
      allowed.push(decl)
    } else {
      disallowed.push(decl)
    }
  }
  return { allowed, disallowed }
}

export function mergeSecretDeclarations(
  projectDeclarations: readonly ProjectSecretDeclaration[] | undefined,
  yamlDeclarations: readonly ProjectSecretDeclaration[] | undefined
): ProjectSecretDeclaration[] {
  return partitionSecretDeclarations(projectDeclarations, { allowed: yamlDeclarations }).allowed
}

export function partitionProjectEnvVars(envVars: Readonly<Record<string, string>> | undefined): {
  env: Record<string, string>
  omittedKeys: string[]
} {
  const env: Record<string, string> = {}
  const omittedKeys: string[] = []
  for (const [key, value] of Object.entries(envVars ?? {})) {
    if (isAllowedProjectSecretEnvName(key)) {
      env[key] = value
    } else {
      omittedKeys.push(key)
    }
  }
  return { env, omittedKeys }
}

export function collectDisallowedRequiredSecrets(
  declarations: readonly ProjectSecretDeclaration[],
  stage: 'build' | 'runtime'
): { name: string; error: string }[] {
  return declarations
    .filter((decl) => {
      if (decl.required === false) {
        return false
      }
      const declStage = decl.stage ?? 'runtime'
      return stage === 'build'
        ? declStage === 'build' || declStage === 'both'
        : declStage === 'runtime' || declStage === 'both'
    })
    .map((decl) => ({
      name: decl.name,
      error: `Disallowed secret environment variable name: "${decl.name}"`
    }))
}
