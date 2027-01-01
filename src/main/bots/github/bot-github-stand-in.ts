// What a bot's chat starts with where its computer has no gh sign-in: a `gh` ahead of the real one,
// Orca as git's credential helper for GitHub, and a name for commits where the person has set none.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, join, parse } from 'node:path'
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
const GH_STAND_IN = `#!/bin/sh\nexec "$ORCA_CLI_COMMAND" ${BOT_GH_COMMAND} "$@"\n`

/** Git's own quoting for a value in its settings files. */
const quoted = (value: string): string =>
  `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`

type Env = Readonly<Record<string, string | undefined>>

/** The app's name for commits, and the person's own settings after it, which win. */
function gitNameFile(appUser: GitHubAppUser, env: Env): string {
  const own =
    env.GIT_CONFIG_GLOBAL === undefined
      ? [`${env.XDG_CONFIG_HOME || '~/.config'}/git/config`, '~/.gitconfig']
      : [env.GIT_CONFIG_GLOBAL]
  return [
    '[user]',
    `\tname = ${quoted(appUser.login)}`,
    `\temail = ${quoted(gitHubAppUserAddress(appUser))}`,
    ...own.filter(Boolean).flatMap((path) => ['[include]', `\tpath = ${quoted(path)}`]),
    ''
  ].join('\n')
}

async function personHasGitName(env: Env): Promise<boolean> {
  const asked = await runProcess({
    program: 'git',
    args: ['config', '--get', 'user.email'],
    // Outside every repository: one repository's name is not the person's.
    cwd: parse(process.cwd()).root,
    env: { ...process.env, ...env },
    timeoutMs: 3_000
  }).catch(() => null)
  return asked?.code === 0 && asked.stdout.trim() !== ''
}

/** Whole or not at all: another chat may be running the file. */
export async function putInPlace(path: string, contents: string, mode: number): Promise<void> {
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
  const parameters = env.GIT_CONFIG_PARAMETERS ?? ''
  return {
    PATH: [bin, ...path].join(delimiter),
    [BOT_GITHUB_DIR_ENV]: root,
    GIT_CONFIG_PARAMETERS: parameters.includes(BOT_GIT_PARAMETERS)
      ? parameters
      : `${parameters} ${BOT_GIT_PARAMETERS}`.trim(),
    // Only then: with a settings file of Orca's, `git config --global` would write there.
    ...(appUser && !(await personHasGitName(env))
      ? { GIT_CONFIG_GLOBAL: await writeGitNameFile(root, appUser, env) }
      : {})
  }
}

async function writeGitNameFile(root: string, appUser: GitHubAppUser, env: Env): Promise<string> {
  const settings = gitNameFile(appUser, env)
  // Named by what it says: chats that start with different settings never share one.
  const name = createHash('sha256').update(settings).digest('hex').slice(0, 12)
  const file = join(root, `gitconfig-${name}`)
  await putInPlace(file, settings, 0o600)
  return file
}
