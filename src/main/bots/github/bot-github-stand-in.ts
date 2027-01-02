// What a bot's chat starts with where its computer has no gh sign-in: a `gh` ahead of the real one,
// Orca as git's credential helper for GitHub, and the app's name for commits that git would refuse for want of one.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, isAbsolute, join, parse } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  gitHubAppUserAddress,
  type GitHubAppUser
} from '#shared/bots/connectors/bot-github-sign-in'
import {
  BOT_GH_COMMAND,
  BOT_GIT_PARAMETERS,
  BOT_GITHUB_DIR_ENV,
  GITHUB_ADDRESSES_OVER_HTTPS,
  NEVER_PERSON_GIT_PARAMETERS,
  neverAskingSshEnv,
  neverPersonSshEnv
} from '#shared/bots/connectors/bot-github-stand-in-env'

// ORCA_CLI_COMMAND is this Orca's own launcher, by its full path.
const GH_STAND_IN = `#!/bin/sh
if [ -z "$ORCA_CLI_COMMAND" ]; then
  echo "Orca's command line can't be found, so this bot can't work on GitHub here. Start Orca again." >&2
  exit 4
fi
exec "$ORCA_CLI_COMMAND" ${BOT_GH_COMMAND} "$@"\n`

/** Git's own quoting for a value in its settings files. */
const quoted = (value: string): string =>
  `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`

type Env = Readonly<Record<string, string | undefined>>

/** Whole or not at all: another chat may be running the file. */
async function putInPlace(path: string, contents: string, mode: number): Promise<void> {
  if ((await readFile(path, 'utf8').catch(() => null)) === contents) {
    return
  }
  const written = `${path}.${randomUUID()}`
  await writeFile(written, contents, { mode })
  await rename(written, path)
}

/** What the session's environment gains, over `env`; the files are written first. `neverPerson`: its
 *  person's own way to GitHub, as their SSH key, is not for this bot; otherwise that goes on, without asking them anything. */
export async function prepareBotGitHubStandIn(
  root: string,
  env: Env,
  appUser: GitHubAppUser | null,
  neverPerson: boolean
): Promise<Record<string, string>> {
  const bin = join(root, 'bin')
  await Promise.all([bin, join(root, 'gh')].map((dir) => mkdir(dir, { recursive: true })))
  await putInPlace(join(bin, 'gh'), GH_STAND_IN, 0o755)
  const path = (env.PATH ?? '').split(delimiter).filter((entry) => entry && entry !== bin)
  const settingsFile =
    neverPerson || (appUser && (await gitRefusesCommits(env)))
      ? await writeGitSettingsFile(root, appUser, env, neverPerson)
      : null
  const parameters = [
    BOT_GIT_PARAMETERS,
    ...(neverPerson ? [NEVER_PERSON_GIT_PARAMETERS] : [])
  ].reduce(
    (all, one) => (all.includes(one) ? all : `${all} ${one}`.trim()),
    env.GIT_CONFIG_PARAMETERS ?? ''
  )
  return {
    PATH: [bin, ...path].join(delimiter),
    [BOT_GITHUB_DIR_ENV]: root,
    GIT_CONFIG_PARAMETERS: parameters,
    ...(neverPerson ? neverPersonSshEnv(env) : neverAskingSshEnv(env)),
    ...(settingsFile ? { GIT_CONFIG_SYSTEM: settingsFile } : {})
  }
}

const askGit = (variable: string, env: Env) =>
  runProcess({
    program: 'git',
    args: ['var', variable],
    cwd: parse(process.cwd()).root,
    env: { ...process.env, ...env },
    timeoutMs: 3_000
  }).catch(() => null)

/** Nobody has set a name, and Git can't make one up from the computer's user. */
async function gitRefusesCommits(env: Env): Promise<boolean> {
  const asked = await Promise.all(
    ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map((name) => askGit(name, env))
  )
  return asked.some((name) => name?.code === 128)
}

/** What Git reads first: the app's name in the lowest rank and, with `neverPerson`, GitHub's addresses
 *  over https, before any rule of the person's. The computer's system settings come after it, then the
 *  person's and the repository's. Null where Git can't say which file it replaces (before 2.41). */
async function writeGitSettingsFile(
  root: string,
  appUser: GitHubAppUser | null,
  env: Env,
  neverPerson: boolean
): Promise<string | null> {
  const asked = await askGit('GIT_CONFIG_SYSTEM', env)
  const system = asked?.code === 0 ? asked.stdout.trim() : ''
  if (!isAbsolute(system) || system.startsWith(join(root, 'gitconfig-'))) {
    return isAbsolute(system) ? system : null
  }
  const settings = [
    ...(appUser
      ? [
          '[user]',
          `\tname = ${quoted(appUser.login)}`,
          // Git ranks the person's EMAIL below every settings file.
          ...(env.EMAIL ? [] : [`\temail = ${quoted(gitHubAppUserAddress(appUser))}`])
        ]
      : []),
    ...(neverPerson
      ? [
          '[url "https://github.com/"]',
          ...GITHUB_ADDRESSES_OVER_HTTPS.flatMap((address) => [
            `\tinsteadOf = ${address}`,
            `\tpushInsteadOf = ${address}`
          ])
        ]
      : []),
    '[include]',
    `\tpath = ${quoted(system)}`,
    ''
  ].join('\n')
  // Named by what it says: chats that start with different settings never share one.
  const name = createHash('sha256').update(settings).digest('hex').slice(0, 12)
  const file = join(root, `gitconfig-${name}`)
  await putInPlace(file, settings, 0o400)
  return file
}
