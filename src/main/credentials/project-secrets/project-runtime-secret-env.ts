import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'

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
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_EXTERNAL_DIFF',
  'GIT_TEMPLATE_DIR',
  'GIT_EXEC_PATH',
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

const RESERVED_SECRET_ENV_PREFIXES = [
  'ORCA_',
  'LD_',
  'DYLD_',
  'ELECTRON_',
  'NPM_CONFIG_',
  'GIT_CONFIG_KEY_',
  'GIT_CONFIG_VALUE_'
]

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
