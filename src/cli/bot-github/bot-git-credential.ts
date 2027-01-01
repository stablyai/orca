// Git's credential helper in a bot's chat whose computer has no gh sign-in. The person's own helpers
// answer first, so a git that works today goes on as it is; only then does the Orca app's sign-in.
import { runProcess } from '@orca/process-host'
import { readFileSync } from 'node:fs'
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOT_GIT_CONFIG_BEFORE_ENV } from '#shared/bots/connectors/bot-github-stand-in-env'
import type { AskSignIn } from './bot-gh'
import { repositoryNamed } from './gh-command'

// What GitHub takes as the user name beside an app's sign-in.
const APP_USER_NAME = 'x-access-token'

export async function runBotGitCredential(operation: string, ask: AskSignIn): Promise<void> {
  const request = readFileSync(0, 'utf8')
  const fields = new Map(
    request.split('\n').flatMap((line): [string, string][] => {
      const at = line.indexOf('=')
      return at > 0 ? [[line.slice(0, at), line.slice(at + 1)]] : []
    })
  )
  if (operation !== 'get') {
    // The app's is kept nowhere, so there is nothing of it to store or forget.
    if (fields.get('username') !== APP_USER_NAME) {
      await personsGit(operation === 'store' ? 'approve' : 'reject', request)
    }
    return
  }
  const own = await personsGit('fill', request)
  if (own) {
    process.stdout.write(own)
    return
  }
  const botToken = readInjectedBotToken()
  const target = repositoryNamed(`https://${fields.get('host')}/${fields.get('path') ?? ''}`)
  if (!botToken || target.kind !== 'repository') {
    return
  }
  const signIn = await ask(botToken, target.repository)
  if (signIn.as === 'app') {
    if (await changesWorkflows()) {
      process.stderr.write(
        "If GitHub refuses this push: orca-bots can't change files in .github/workflows. A person has to push that change.\n"
      )
    }
    process.stdout.write(`username=${APP_USER_NAME}\npassword=${signIn.token}\n`)
  } else if (signIn.as === 'nobody') {
    process.stderr.write(`${signIn.message}\n`)
    process.stdout.write('quit=1\n')
  }
}

async function personsGit(
  operation: 'fill' | 'approve' | 'reject',
  request: string
): Promise<string | null> {
  const { GIT_CONFIG_GLOBAL: _orcas, ...env } = process.env
  const before = process.env[BOT_GIT_CONFIG_BEFORE_ENV]
  const asked = await runProcess({
    program: 'git',
    args: ['credential', operation],
    input: request,
    // A person's helper may wait for them, as it does without Orca.
    timeoutMs: null,
    env: {
      ...env,
      ...(before === undefined ? {} : { GIT_CONFIG_GLOBAL: before }),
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
