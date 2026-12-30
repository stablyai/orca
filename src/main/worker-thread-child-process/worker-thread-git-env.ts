import type { WorkerThreadGitEnvRecipe } from './worker-thread-child-process-protocol'

// Kept local to worker-thread-child-process so the worker entry never pulls node-worker-daemon (~220 KB)
// or inflates node-worker-core. Parity with git-process-env.ts is enforced by git-process-env-worker.test.ts.

const GIT_CONFIG_WSLENV_KEY_RE = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/
const GIT_CONFIG_INDEXED_KEY_RE = /^GIT_CONFIG_(?:KEY|VALUE)_(\d+)$/

function addWslEnvKeys(env: Record<string, string | undefined>, keys: readonly string[]): void {
  let existing = env.WSLENV
  for (const key of Object.keys(env)) {
    if (key === 'WSLENV' || key.toUpperCase() !== 'WSLENV') {
      continue
    }
    const value = env[key]
    delete env[key]
    if (value !== undefined) {
      existing = existing === undefined ? value : `${existing}:${value}`
    }
  }

  // An explicit empty list opts out of inheritance. A name may repeat: WSL reads each entry's flags.
  const tokens = (existing ?? process.env.WSLENV ?? '').split(':').filter(Boolean)
  const names = new Set(tokens.map((token) => token.split('/')[0]))
  for (const key of keys) {
    const name = key.split('/')[0]
    if (!names.has(name)) {
      tokens.push(key)
      names.add(name)
    }
  }
  env.WSLENV = tokens.join(':')
}

function validGitConfigEnvKeys(env: NodeJS.ProcessEnv): string[] {
  const rawCount = env.GIT_CONFIG_COUNT
  const indexedKeys = Object.keys(env).filter((key) => GIT_CONFIG_INDEXED_KEY_RE.test(key))
  if (rawCount === undefined) {
    return indexedKeys.length === 0
      ? Object.keys(env).filter((key) => GIT_CONFIG_WSLENV_KEY_RE.test(key))
      : []
  }
  if (!/^(?:0|[1-9]\d*)$/.test(rawCount)) {
    return []
  }
  const count = Number(rawCount)
  if (!Number.isSafeInteger(count) || indexedKeys.length !== count * 2) {
    return []
  }
  for (let index = 0; index < count; index++) {
    if (
      typeof env[`GIT_CONFIG_KEY_${index}`] !== 'string' ||
      typeof env[`GIT_CONFIG_VALUE_${index}`] !== 'string'
    ) {
      return []
    }
  }
  for (const key of indexedKeys) {
    const match = key.match(GIT_CONFIG_INDEXED_KEY_RE)
    if (!match || String(Number(match[1])) !== match[1] || Number(match[1]) >= count) {
      return []
    }
  }
  return Object.keys(env).filter((key) => GIT_CONFIG_WSLENV_KEY_RE.test(key))
}

/** Apply a standard Git env recipe on the worker's live SHARE_ENV process.env without mutating it. */
export function applyWorkerGitEnvRecipe(
  recipe: WorkerThreadGitEnvRecipe,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv }
  if (recipe.nonInteractive || recipe.untranslatedOutput) {
    next.LANGUAGE = 'en'
    next.LC_ALL = 'en_US.UTF-8'
    next.LANG = 'en_US.UTF-8'
    next.GIT_LITERAL_PATHSPECS = '0'
    next.GIT_GLOB_PATHSPECS = '0'
    next.GIT_NOGLOB_PATHSPECS = '0'
    next.GIT_ICASE_PATHSPECS = '0'
  }
  if (recipe.nonInteractive) {
    next.GIT_TERMINAL_PROMPT = '0'
    next.GIT_ASKPASS = next.GIT_ASKPASS ?? ''
    next.SSH_ASKPASS = next.SSH_ASKPASS ?? ''
    next.GCM_INTERACTIVE = 'never'
    if (platform === 'win32') {
      addWslEnvKeys(next, [
        'GIT_TERMINAL_PROMPT',
        'GCM_INTERACTIVE',
        ...validGitConfigEnvKeys(next)
      ])
      next.WSL_UTF8 = '1'
    }
    if (!next.GIT_SSH_COMMAND && !next.GIT_SSH) {
      next.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
      if (platform === 'win32') {
        addWslEnvKeys(next, ['GIT_SSH_COMMAND'])
      }
    }
  }
  if (recipe.optionalLocksDisabled) {
    next.GIT_OPTIONAL_LOCKS = '0'
  }
  return next
}
