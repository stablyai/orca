import type {
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '#shared/project/project-config-types'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { removeWslEnvKeys } from '#shared/shell/wsl/wsl-env'

export const INFISICAL_AUTH_ENV_KEYS = [
  'INFISICAL_TOKEN',
  'INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN'
] as const

export function projectSecretEnvToDelete(
  connectors: ProjectSecretConnectorsConfig | undefined
): readonly string[] {
  return connectors?.infisical?.enabled ? INFISICAL_AUTH_ENV_KEYS : []
}

export function isDeletedProjectEnvKey(
  key: string,
  keys: readonly string[],
  platform = process.platform
): boolean {
  return keys.includes(platform === 'win32' ? key.toUpperCase() : key)
}

export function scrubProjectSecretEnv(
  env: NodeJS.ProcessEnv,
  envToDelete: readonly string[] | undefined,
  platform = process.platform
): void {
  const keys = INFISICAL_AUTH_ENV_KEYS.filter((key) => envToDelete?.includes(key))
  if (!keys.length) {
    return
  }
  deleteEnvKeys(env, keys, platform)
  if (platform === 'win32') {
    removeWslEnvKeys(env, keys)
  }
}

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
  const upper = name.trim().toUpperCase()
  if (!upper || RESERVED_SECRET_ENV_EXACT.has(upper)) {
    return false
  }
  return !RESERVED_SECRET_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
}

export function mergeSecretDeclarations(
  projectDeclarations: readonly ProjectSecretDeclaration[] | undefined,
  yamlDeclarations: readonly ProjectSecretDeclaration[] | undefined
): ProjectSecretDeclaration[] {
  const byName = new Map<string, ProjectSecretDeclaration>()
  for (const decl of yamlDeclarations ?? []) {
    if (!isAllowedProjectSecretEnvName(decl.name)) {
      continue
    }
    byName.set(decl.name, decl)
  }
  for (const decl of projectDeclarations ?? []) {
    if (!isAllowedProjectSecretEnvName(decl.name)) {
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
