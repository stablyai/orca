import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

type ConfigEntry = readonly [key: string, value: string]

/**
 * Checkouts Space reads may be nobody's: their repo config must not run programs. Config from
 * GIT_CONFIG_KEY_n/VALUE_n wins over repo config, keeps key and value apart (a section name with
 * "=" cannot shift them), and reaches git's child processes too.
 */
const SAFE_CONFIG: readonly ConfigEntry[] = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['core.pager', 'cat'],
  ['core.sshCommand', ''],
  ['core.askPass', ''],
  ['diff.external', ''],
  ['credential.helper', ''],
  ['protocol.allow', 'never']
]

/**
 * The process env without inherited GIT_* routing (GIT_DIR, GIT_WORK_TREE, …), no system config,
 * and the given config entries.
 */
export function spaceReclaimGitEnv(
  config: readonly ConfigEntry[] = SAFE_CONFIG,
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (!key.toUpperCase().startsWith('GIT_')) {
      clean[key] = value
    }
  }
  clean.GIT_CONFIG_NOSYSTEM = '1'
  clean.GIT_CONFIG_COUNT = String(config.length)
  config.forEach(([key, value], index) => {
    clean[`GIT_CONFIG_KEY_${index}`] = key
    clean[`GIT_CONFIG_VALUE_${index}`] = value
  })
  return clean
}

const DRIVER_KEY = /^filter\.([\s\S]+)\.(?:clean|smudge|process|required)$/i

/** Every filter driver the checkout's config names (any scope), emptied so status cannot run it. */
async function filterOverrides(cwd: string, signal?: AbortSignal): Promise<ConfigEntry[]> {
  const result = await gitExecFileAsync(
    ['config', '-z', '--name-only', '--get-regexp', '^filter\\.'],
    {
      cwd,
      signal,
      env: spaceReclaimGitEnv()
    }
  ).catch((error: unknown) => {
    // Exit 1 means no key matched; anything else is a failure the caller must see.
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return { stdout: '' }
    }
    throw error
  })
  const names = new Set<string>()
  for (const key of result.stdout.split('\0')) {
    const match = DRIVER_KEY.exec(key)
    if (match) {
      names.add(match[1])
    }
  }
  return [...names].flatMap((name): ConfigEntry[] => [
    [`filter.${name}.clean`, ''],
    [`filter.${name}.smudge`, ''],
    [`filter.${name}.process`, ''],
    [`filter.${name}.required`, 'false']
  ])
}

/**
 * Runs git in a checkout Orca may not own, with every config-driven program turned off. filterDirs
 * adds checkouts whose own config (e.g. a worktree's config.worktree) git will also read.
 */
export async function runSpaceReclaimGit(
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
  filterDirs: readonly string[] = []
): Promise<{ stdout: string }> {
  const filters = (
    await Promise.all([cwd, ...filterDirs].map((dir) => filterOverrides(dir, signal)))
  ).flat()
  return gitExecFileAsync(['--no-optional-locks', ...args], {
    cwd,
    signal,
    env: spaceReclaimGitEnv([...SAFE_CONFIG, ...filters])
  })
}
