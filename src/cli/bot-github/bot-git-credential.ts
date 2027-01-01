// Git's credential helper in a bot's chat that doesn't work with the computer's own gh. An account
// connected to the bot is the only one it uses. Otherwise the person's own helpers answer first, so a
// git that works today goes on as it is; only then does the Orca app's sign-in.
import { runProcess } from '@orca/process-host'
import { readFileSync } from 'node:fs'
import type { BotGitHubSignIn } from '#shared/bots/connectors/bot-github-sign-in'
import { BOT_GIT_PARAMETERS } from '#shared/bots/connectors/bot-github-stand-in-env'
import { errorMessage } from '#shared/errors/error-message'
import type { AskSignIn } from './bot-gh'
import { repositoryNamed } from './gh-command'

// What GitHub takes as the user name beside a token.
const TOKEN_USER_NAME = 'x-access-token'

export async function runBotGitCredential(operation: string, ask: AskSignIn): Promise<void> {
  const request = readFileSync(0, 'utf8')
  const fields = new Map(
    request.split('\n').flatMap((line): [string, string][] => {
      const at = line.indexOf('=')
      return at > 0 ? [[line.slice(0, at), line.slice(at + 1)]] : []
    })
  )
  if (operation !== 'get') {
    const store = operation === 'store'
    // Orca's is kept nowhere. A refused one may still be the person's own, under the same name.
    const isOrcas = fields.get('username') === TOKEN_USER_NAME
    // A connected account's goes to no other helper, not even to be forgotten.
    if (!isOrcas || (!store && !usesOnlyConnected(await ask(null)))) {
      await personsGit(store ? 'approve' : 'reject', request)
    }
    return
  }
  // Without a repository only a connected account answers, and the app isn't asked for anything.
  const connected = await ask(null).catch(
    // Git would go on to ask elsewhere, and push as somebody else.
    (error: unknown): BotGitHubSignIn => ({
      as: 'nobody',
      never: true,
      message: errorMessage(error)
    })
  )
  if (connected.as === 'account') {
    answer(connected.token)
    return
  }
  if (usesOnlyConnected(connected)) {
    refuse(connected.message)
    return
  }
  const own = await personsGit('fill', request)
  if (own) {
    process.stdout.write(own)
    return
  }
  const target = repositoryNamed(`https://${fields.get('host')}/${fields.get('path') ?? ''}`)
  if (target.kind !== 'repository') {
    return
  }
  const signIn = await ask(target.repository)
  if (signIn.as === 'app') {
    // Git asks in the same words for a fetch and a push, so this says it before both.
    const later = `After an owner of ${target.repository.split('/')[0]} allows it on GitHub, try again in a minute.`
    if (signIn.code === 'none') {
      refuse(`orca-bots can't read or change code in ${target.repository} yet. ${later}`)
      return
    }
    if (signIn.code === 'read') {
      process.stderr.write(
        `orca-bots can only read code in ${target.repository}, so a push won't work yet. ${later}\n`
      )
    } else if (await changesWorkflows()) {
      process.stderr.write(
        "If GitHub refuses this push: orca-bots can't change files in .github/workflows. A person has to push that change.\n"
      )
    }
    answer(signIn.token)
  } else if (signIn.as === 'nobody') {
    refuse(signIn.message)
  }
}

function usesOnlyConnected(
  signIn: BotGitHubSignIn
): signIn is Exclude<BotGitHubSignIn, { as: 'computer' | 'app' }> {
  return signIn.as === 'account' || (signIn.as === 'nobody' && signIn.never === true)
}

function answer(token: string): void {
  process.stdout.write(`username=${TOKEN_USER_NAME}\npassword=${token}\n`)
}

function refuse(message: string): void {
  process.stderr.write(`${message}\n`)
  process.stdout.write('quit=1\n')
}

async function personsGit(
  operation: 'fill' | 'approve' | 'reject',
  request: string
): Promise<string | null> {
  const { GIT_CONFIG_PARAMETERS: parameters = '', ...env } = process.env
  const own = parameters.replace(BOT_GIT_PARAMETERS, '').trim()
  const asked = await runProcess({
    program: 'git',
    args: ['credential', operation],
    input: request,
    // A person's helper may wait for them, as it does without Orca.
    timeoutMs: null,
    env: {
      ...env,
      ...(own ? { GIT_CONFIG_PARAMETERS: own } : {}),
      GIT_TERMINAL_PROMPT: '0'
    }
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
