import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import { scopedSecretBindingKey } from '../../../shared/project/secrets/secret-scope-matching'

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
  const byKey = new Map<string, ProjectSecretDeclaration>()
  for (const decl of yamlDeclarations ?? []) {
    if (!isAllowedProjectSecretEnvName(decl.name)) {
      continue
    }
    byKey.set(scopedSecretBindingKey(decl.name, decl.pathScope), decl)
  }
  for (const decl of projectDeclarations ?? []) {
    if (!isAllowedProjectSecretEnvName(decl.name)) {
      continue
    }
    const key = scopedSecretBindingKey(decl.name, decl.pathScope)
    const existing = byKey.get(key)
    byKey.set(key, {
      ...existing,
      ...decl,
      required: Boolean(existing?.required || decl.required)
    })
  }
  return [...byKey.values()]
}
