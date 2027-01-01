// `gh` in a bot's chat whose computer has no gh sign-in: the real gh, with the Orca app's sign-in for
// the one repository the command is about. Orca is asked at each command, so none is ever too old.
import { runProcess, spawnProcess } from '@orca/process-host'
import { fstatSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { BotGitHubSignIn } from '#shared/bots/connectors/bot-github-sign-in'
import { BOT_GITHUB_DIR_ENV } from '#shared/bots/connectors/bot-github-stand-in-env'
import { RuntimeClientError } from '../runtime/connection/types'
import { ReadInputs } from './bot-gh-inputs'
import {
  commandFirst,
  ghTarget,
  needsNoSignIn,
  onlyAPersonMay,
  PERSON_ONLY,
  printsSignIn
} from './gh-command'

export type AskSignIn = (botToken: string, repository: string | null) => Promise<BotGitHubSignIn>

// gh's own exit code for a command that needs a sign-in.
const NEEDS_SIGN_IN = 4

export async function runBotGh(given: readonly string[], ask: AskSignIn): Promise<number> {
  const args = commandFirst(given)
  const env = withoutStandIn(process.env)
  const botToken = readInjectedBotToken()
  // A project's own token is what this bot was given for GitHub.
  if (!botToken || env.GH_TOKEN || env.GITHUB_TOKEN || needsNoSignIn(args)) {
    return await runGh(given, env)
  }
  const target = ghTarget(args, env, await folderRemote())
  if (target.kind === 'elsewhere') {
    return await runGh(given, env)
  }
  const signIn = await ask(botToken, target.kind === 'repository' ? target.repository : null)
  if (signIn.as === 'computer') {
    return await runGh(given, env)
  }
  if (signIn.as === 'nobody') {
    return refuse(signIn.message)
  }
  if (printsSignIn(args)) {
    return refuse('gh and git are signed in for this bot; the sign-in itself is not shown.')
  }
  const inputs = new ReadInputs()
  if (onlyAPersonMay(args, (file) => inputs.read(file))) {
    return refuse(PERSON_ONLY)
  }
  return await inputs.handOn(given, (again, input) =>
    runGh(again, { ...env, ...appEnv(signIn.token) }, input)
  )
}

function refuse(message: string): number {
  process.stderr.write(`${message}\n`)
  return NEEDS_SIGN_IN
}

/** gh's own folder for these, so that no setting or alias of the person's changes the command. */
function appEnv(token: string): NodeJS.ProcessEnv {
  const root = process.env[BOT_GITHUB_DIR_ENV]
  return {
    GH_TOKEN: token,
    GH_PROMPT_DISABLED: '1',
    ...(root ? { GH_CONFIG_DIR: join(root, 'gh') } : {})
  }
}

function withoutStandIn(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const root = env[BOT_GITHUB_DIR_ENV]
  const bin = root && join(root, 'bin')
  const path = (env.PATH ?? '').split(delimiter).filter((entry) => entry && entry !== bin)
  return { ...env, PATH: path.join(delimiter) }
}

/** The folder's repository, in the order gh looks: one it was told, then upstream, github, origin. */
async function folderRemote(): Promise<string | null> {
  const { stdout } = await runProcess({
    program: 'git',
    args: ['config', '--get-regexp', '^remote\\..*\\.(url|gh-resolved)$']
  }).catch(() => ({ stdout: '' }))
  const urls = new Map<string, string>()
  let resolved: string | undefined
  for (const line of stdout.split('\n')) {
    const [, name, key, value] = /^remote\.(.+)\.(url|gh-resolved) (.+)$/.exec(line) ?? []
    if (!name || !value) {
      continue
    }
    if (key === 'url') {
      urls.set(name, urls.get(name) ?? value)
    } else if (value !== 'other') {
      resolved = value === 'base' ? name : value
    }
  }
  if (resolved && !urls.has(resolved)) {
    return resolved
  }
  const name = [resolved, 'upstream', 'github', 'origin'].find((one) => one && urls.has(one))
  return (name ? urls.get(name) : [...urls.values()][0]) ?? null
}

function isOpen(fd: number): boolean {
  try {
    fstatSync(fd)
    return true
  } catch {
    return false
  }
}

function runGh(args: readonly string[], env: NodeJS.ProcessEnv, input?: Buffer): Promise<number> {
  // A shell's <(…) is an open file of this process that gh must get under the same number.
  const open = args.flatMap((arg) => {
    const fd = Number(/^(?:[^=\s]+=)?@?\/dev\/fd\/(\d+)$/.exec(arg)?.[1])
    return fd > 2 && fd < 256 && isOpen(fd) ? [fd] : []
  })
  const extra = Array.from({ length: Math.max(2, ...open) - 2 }, (_, index) =>
    open.includes(index + 3) ? index + 3 : ('ignore' as const)
  )
  return new Promise((resolve, reject) => {
    const child = spawnProcess({
      program: 'gh',
      args: [...args],
      env,
      stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit', ...extra]
    })
    // gh may end before it has read everything; its exit code says why.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
    child.once('error', (error: NodeJS.ErrnoException) =>
      reject(
        error.code === 'ENOENT'
          ? new RuntimeClientError(
              'not_found',
              "gh isn't installed on this computer. Pushing with git works without it; pull requests and issues need it."
            )
          : error
      )
    )
    child.once('close', (code) => resolve(code ?? 1))
  })
}
