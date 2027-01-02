// Git's credential helper in a bot's chat that doesn't work with the computer's own gh. An account
// connected to the bot is the only one it uses, and a team's bot has the Orca app's. Otherwise the
// person's own helpers answer first, so a git that works today goes on as it is; only then the app.
import { runProcess } from '@orca/process-host'
import { readFileSync } from 'node:fs'
import type { BotGitHubSignIn } from '#shared/bots/connectors/bot-github-sign-in'
import {
  BOT_GIT_PARAMETERS,
  NEVER_PERSON_GIT_PARAMETERS,
  PERSONS_SSH_ENV
} from '#shared/bots/connectors/bot-github-stand-in-env'
import { errorMessage } from '#shared/errors/error-message'
import { gitCredentialPromptGuardEnv } from '#shared/git/commands/git-credential-prompt-env'
import type { AskSignIn } from './bot-gh'
import { repositoryNamed } from './gh-command'

// What GitHub takes as the user name beside a token.
const TOKEN_USER_NAME = 'x-access-token'

// A chat older than this Orca has other parameters than the ones taken out below: never ask in a circle.
const ASKS_PERSONS_GIT = 'ORCA_BOT_ASKS_PERSONS_GIT'

export async function runBotGitCredential(
  operation: string,
  ask: AskSignIn,
  request = readFileSync(0, 'utf8')
): Promise<void> {
  const fields = credentialFields(request)
  if (operation !== 'get') {
    await storeOrForget(operation === 'store', request, fields, ask)
    return
  }
  if (fields.get('protocol') !== 'https') {
    refuse('GitHub is signed in to over https only.')
    return
  }
  const asked = (repository: string | null): Promise<BotGitHubSignIn> =>
    ask(repository).catch((error: unknown) => ({
      as: 'nobody',
      // Git would go on to ask elsewhere, and push as somebody else.
      never: true,
      message: errorMessage(error)
    }))
  // Without a repository only a connected account answers, and the app isn't asked for anything.
  const first = await asked(null)
  if (first.as === 'account') {
    answer(first.token)
    return
  }
  const own = neverComputers(first) ? null : await personsGit('fill', request)
  if (own) {
    process.stdout.write(own)
    return
  }
  const target = repositoryNamed(`https://${fields.get('host')}/${fields.get('path') ?? ''}`)
  if (target.kind !== 'repository') {
    if (first.as === 'nobody' && first.never) {
      refuse(first.message)
    }
    return
  }
  const signIn = await asked(target.repository)
  if (signIn.as === 'app') {
    await answerAsApp(signIn, target.repository)
  } else if (signIn.as === 'account') {
    answer(signIn.token)
  } else if (signIn.as === 'nobody') {
    refuse(signIn.message)
  } else if (signIn.as === 'computer' && process.env[PERSONS_SSH_ENV] !== undefined) {
    // Their SSH address was turned into https for the bot, and the chat is theirs now.
    refuse(
      "This chat can no longer use the bot's GitHub sign-in. Start this chat again to go on with your own."
    )
  }
}

/** Git's request, one key=value a line. */
function credentialFields(request: string): Map<string, string> {
  return new Map(
    request.split('\n').flatMap((line): [string, string][] => {
      const at = line.indexOf('=')
      return at > 0 ? [[line.slice(0, at), line.slice(at + 1)]] : []
    })
  )
}

/** Git says a sign-in worked (store) or was refused (forget); only the person's own helpers keep any. */
async function storeOrForget(
  store: boolean,
  request: string,
  fields: ReadonlyMap<string, string>,
  ask: AskSignIn
): Promise<void> {
  // Orca's is kept nowhere. A refused one may still be the person's own, under the same name.
  const isOrcas = fields.get('username') === TOKEN_USER_NAME
  // A connected account's goes to no other helper, not even to be forgotten.
  if (!isOrcas || (!store && !neverComputers(await ask(null)))) {
    await personsGit(store ? 'approve' : 'reject', request)
  }
}

/** Signs in as the Orca app, saying first what it can't do in this repository. */
async function answerAsApp(
  signIn: Extract<BotGitHubSignIn, { as: 'app' }>,
  repository: string
): Promise<void> {
  // Git asks in the same words for a fetch and a push, so this says it before both.
  const later = `After an owner of ${repository.split('/')[0]} allows it on GitHub, try again in a minute.`
  if (signIn.code === 'none') {
    refuse(`orca-bots can't read or change code in ${repository} yet. ${later}`)
    return
  }
  if (signIn.code === 'read') {
    process.stderr.write(
      `orca-bots can only read code in ${repository}, so a push won't work yet. ${later}\n`
    )
  } else if (await changesWorkflows()) {
    process.stderr.write(
      "If GitHub refuses this push: orca-bots can't change files in .github/workflows. A person has to push that change.\n"
    )
  }
  answer(signIn.token)
}

function neverComputers(signIn: BotGitHubSignIn): boolean {
  return signIn.as === 'account' || (signIn.as === 'nobody' && signIn.never === true)
}

function answer(token: string): void {
  process.stdout.write(`username=${TOKEN_USER_NAME}\npassword=${token}\n`)
}

function refuse(message: string): void {
  process.stderr.write(`${message}\n`)
  process.stdout.write('quit=1\n')
}

/** Their login for `fill`, if a helper has one; none may open a window or ask for a password. */
async function personsGit(
  operation: 'fill' | 'approve' | 'reject',
  request: string
): Promise<string | null> {
  if (process.env[ASKS_PERSONS_GIT]) {
    return null
  }
  const { GIT_CONFIG_PARAMETERS: parameters = '', ...env } = process.env
  const own = [BOT_GIT_PARAMETERS, NEVER_PERSON_GIT_PARAMETERS]
    .reduce((all, ours) => all.replaceAll(ours, ''), parameters)
    .trim()
  const asked = await runProcess({
    program: 'git',
    args: ['-c', 'credential.interactive=false', 'credential', operation],
    input: request,
    timeoutMs: null,
    env: gitCredentialPromptGuardEnv({
      ...env,
      ...(own ? { GIT_CONFIG_PARAMETERS: own } : {}),
      [ASKS_PERSONS_GIT]: '1',
      // Even an askpass program of the person's own is a window.
      GIT_ASKPASS: '',
      SSH_ASKPASS: ''
    })
  })
  return asked.code === 0 && /^password=./m.test(asked.stdout) ? asked.stdout : null
}

/** A commit here that no remote has yet touches a workflow file. */
async function changesWorkflows(): Promise<boolean> {
  const found = await runProcess({
    program: 'git',
    args: [
      'log',
      '--max-count=1',
      '--format=%h',
      'HEAD',
      '--not',
      '--remotes',
      '--',
      ':/.github/workflows'
    ]
  })
  return found.code === 0 && found.stdout.trim() !== ''
}
