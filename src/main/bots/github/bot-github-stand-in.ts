// The gh and git settings a bot's chat starts with where its computer has no gh sign-in: a `gh` ahead
// of the real one, and a git settings file that includes the person's own and asks Orca only last.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import {
  gitHubAppUserAddress,
  type GitHubAppUser
} from '#shared/bots/connectors/bot-github-sign-in'
import {
  BOT_GH_COMMAND,
  BOT_GIT_CONFIG_BEFORE_ENV,
  BOT_GIT_CREDENTIAL_COMMAND,
  BOT_GITHUB_DIR_ENV
} from '#shared/bots/connectors/bot-github-stand-in-env'

// ORCA_CLI_COMMAND is this Orca's own launcher, by its full path.
const GH_STAND_IN = `#!/bin/sh\nexec "$ORCA_CLI_COMMAND" ${BOT_GH_COMMAND} "$@"\n`

/** Git's own quoting for a value in its settings files. */
const quoted = (value: string): string =>
  `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`

function botGitConfig(
  appUser: GitHubAppUser | null,
  env: { before: string | undefined; xdg: string | undefined }
): string {
  const own =
    env.before === undefined
      ? [`${env.xdg || '~/.config'}/git/config`, '~/.gitconfig']
      : [env.before]
  return [
    // First, so a name the person has set wins over it.
    ...(appUser
      ? [
          '[user]',
          `\tname = ${quoted(appUser.login)}`,
          `\temail = ${quoted(gitHubAppUserAddress(appUser))}`
        ]
      : []),
    ...own.filter(Boolean).flatMap((path) => ['[include]', `\tpath = ${quoted(path)}`]),
    // The empty helper clears the person's; Orca's asks those first (bot-git-credential.ts).
    '[credential "https://github.com"]',
    '\thelper = ""',
    `\thelper = ${quoted(`!"$ORCA_CLI_COMMAND" ${BOT_GIT_CREDENTIAL_COMMAND}`)}`,
    '\tuseHttpPath = true',
    ''
  ].join('\n')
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
  env: Readonly<Record<string, string | undefined>>,
  appUser: GitHubAppUser | null
): Promise<Record<string, string>> {
  const bin = join(root, 'bin')
  await Promise.all([bin, join(root, 'gh')].map((dir) => mkdir(dir, { recursive: true })))
  const before =
    env[BOT_GITHUB_DIR_ENV] === undefined ? env.GIT_CONFIG_GLOBAL : env[BOT_GIT_CONFIG_BEFORE_ENV]
  const settings = botGitConfig(appUser, { before, xdg: env.XDG_CONFIG_HOME })
  // Named by what it says: chats that start with different settings never share one.
  const name = createHash('sha256').update(settings).digest('hex').slice(0, 12)
  const gitConfig = join(root, `gitconfig-${name}`)
  await Promise.all([
    putInPlace(join(bin, 'gh'), GH_STAND_IN, 0o755),
    putInPlace(gitConfig, settings, 0o600)
  ])
  const path = (env.PATH ?? '').split(delimiter).filter((entry) => entry && entry !== bin)
  return {
    PATH: [bin, ...path].join(delimiter),
    GIT_CONFIG_GLOBAL: gitConfig,
    [BOT_GITHUB_DIR_ENV]: root,
    ...(before === undefined ? {} : { [BOT_GIT_CONFIG_BEFORE_ENV]: before })
  }
}
