// What a bot's chat starts with where its computer has no gh sign-in: a `gh` ahead of the real one,
// Orca as git's credential helper for GitHub, and the app's name for commits where nobody has set one.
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
  BOT_GITHUB_DIR_ENV
} from '#shared/bots/connectors/bot-github-stand-in-env'

// ORCA_CLI_COMMAND is this Orca's own launcher, by its full path.
const GH_STAND_IN = `#!/bin/sh
if [ -z "$ORCA_CLI_COMMAND" ]; then
  echo "Orca's command line can't be found, so this bot can't work on GitHub here. Start Orca again." >&2
  exit 4
fi
exec "$ORCA_CLI_COMMAND" ${BOT_GH_COMMAND} "$@"\n`

// Git then refuses a commit and says how to set a name, rather than publish the computer's user name.
const NO_COMPUTER_NAME = "'user.useConfigOnly=true'"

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

/** What the session's environment gains, over `env`; the files are written first. */
export async function prepareBotGitHubStandIn(
  root: string,
  env: Env,
  appUser: GitHubAppUser | null
): Promise<Record<string, string>> {
  const bin = join(root, 'bin')
  await Promise.all([bin, join(root, 'gh')].map((dir) => mkdir(dir, { recursive: true })))
  await putInPlace(join(bin, 'gh'), GH_STAND_IN, 0o755)
  const path = (env.PATH ?? '').split(delimiter).filter((entry) => entry && entry !== bin)
  const nameFile = appUser && (await writeGitNameFile(root, appUser, env))
  const parameters = [BOT_GIT_PARAMETERS, ...(nameFile ? [] : [NO_COMPUTER_NAME])].reduce(
    (all, one) => (all.includes(one) ? all : `${all} ${one}`.trim()),
    env.GIT_CONFIG_PARAMETERS ?? ''
  )
  return {
    PATH: [bin, ...path].join(delimiter),
    [BOT_GITHUB_DIR_ENV]: root,
    GIT_CONFIG_PARAMETERS: parameters,
    ...(nameFile ? { GIT_CONFIG_SYSTEM: nameFile } : {})
  }
}

/** The app's name in the lowest rank: the computer's system settings come after it, then the person's
 *  and the repository's. Null where Git can't say which file it replaces (before 2.41). */
async function writeGitNameFile(
  root: string,
  appUser: GitHubAppUser,
  env: Env
): Promise<string | null> {
  const asked = await runProcess({
    program: 'git',
    args: ['var', 'GIT_CONFIG_SYSTEM'],
    cwd: parse(process.cwd()).root,
    env: { ...process.env, ...env },
    timeoutMs: 3_000
  }).catch(() => null)
  const system = asked?.code === 0 ? asked.stdout.trim() : ''
  if (!isAbsolute(system) || system.startsWith(join(root, 'gitconfig-'))) {
    return isAbsolute(system) ? system : null
  }
  const settings = [
    '[user]',
    `\tname = ${quoted(appUser.login)}`,
    // Git ranks the person's EMAIL below every settings file.
    ...(env.EMAIL ? [] : [`\temail = ${quoted(gitHubAppUserAddress(appUser))}`]),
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
