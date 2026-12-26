import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env-keys'
import type { WorkerThreadGitEnvRecipe } from './worker-thread-child-process-protocol'

// Share only the dependency-free WSLENV helper. Importing the full Git environment pulls in
// node-worker-daemon. git-process-env-worker.test.ts checks parity with the main process.

const GIT_CONFIG_WSLENV_KEY_RE = /^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/
const GIT_CONFIG_INDEXED_KEY_RE = /^GIT_CONFIG_(?:KEY|VALUE)_(\d+)$/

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
