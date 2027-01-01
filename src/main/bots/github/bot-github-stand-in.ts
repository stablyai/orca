// What a bot's chat starts with where its computer has no gh sign-in: a `gh` ahead of the real one,
// Orca as git's credential helper for GitHub, and a mail for commits where the person has set none.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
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

type Env = Readonly<Record<string, string | undefined>>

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
    // What git takes where no mail is set anywhere, so that GitHub shows such a commit as the app's.
    ...(appUser && !env.EMAIL ? { EMAIL: gitHubAppUserAddress(appUser) } : {})
  }
}
