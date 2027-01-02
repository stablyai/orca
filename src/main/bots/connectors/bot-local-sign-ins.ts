// Whether this computer is signed in to the tools a bot works as its owner with: gh, git, and a Linear key.
import { createHash } from 'node:crypto'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { LocalSignIns } from '#shared/bots/connectors/bot-connectors-view'
import { personsGit } from '#shared/bots/connectors/persons-git-login'
import {
  GH_NOT_LOGGED_IN,
  isHostCommandMissing
} from '../../git/command-runner/hosted-cli/github-cli-host-fallback'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'

const GH_TOKEN_TIMEOUT_MS = 5_000
const GIT_LOGIN_TIMEOUT_MS = 5_000
// Every connector surface shown at once reads it; an owner back from `gh auth login` sees it soon.
const GH_SIGN_IN_FRESH_MS = 15_000

// Whose token gh last had here, and the login read for it; one read per token.
let ghAccount: { token: string; login?: string | null } | null = null

let ghSignIn: { read: Promise<LocalSignIns['gh']>; at: number } | null = null

async function askGhSignIn(): Promise<LocalSignIns['gh']> {
  try {
    const { stdout } = await ghExecFileAsync(['auth', 'token'], { timeout: GH_TOKEN_TIMEOUT_MS })
    const token = createHash('sha256').update(stdout.trim()).digest('hex')
    if (ghAccount?.token !== token) {
      ghAccount = { token }
    }
    return stdout.trim() ? 'signed-in' : 'signed-out'
  } catch (error) {
    if (isHostCommandMissing(error, 'gh')) {
      return 'missing'
    }
    const { stdout, stderr } = extractExecError(error)
    // gh before 2.17 has no `auth token`; its `auth status` exits 0 only when signed in.
    if (/unknown command "token" for "gh auth"/.test(`${stdout}\n${stderr}`)) {
      return ghExecFileAsync(['auth', 'status'], { timeout: GH_TOKEN_TIMEOUT_MS }).then(
        () => 'signed-in',
        (statusError: unknown) =>
          GH_NOT_LOGGED_IN.test(extractExecError(statusError).stderr) ? 'signed-out' : undefined
      )
    }
    return GH_NOT_LOGGED_IN.test(stderr) ? 'signed-out' : undefined
  }
}

/** The account gh is signed in as here, as known with its sign-in; the first ask after that changed
 *  only starts the read, so that nobody waits for it. */
export function knownGhLogin(): string | null {
  const account = ghAccount
  if (account && account.login === undefined) {
    account.login = null
    // One that failed is read again with the next ask.
    void readGhLogin().then((login) => (account.login = login))
  }
  return account?.login ?? null
}

/** Read from gh's settings without asking GitHub; null while a token in the environment decides it. */
async function readGhLogin(): Promise<string | null | undefined> {
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    return null
  }
  return await ghExecFileAsync(['config', 'get', 'user', '-h', 'github.com'], {
    timeout: GH_TOKEN_TIMEOUT_MS
  }).then(
    ({ stdout }) => stdout.trim() || null,
    () => undefined
  )
}

let lastRead: LocalSignIns['gh']

export const lastGhSignIn = (): LocalSignIns['gh'] => lastRead

/** As last read, for whoever can't wait; it is read again for the next ask. */
export function knownGhSignIn(): LocalSignIns['gh'] {
  void readGhSignIn()
  return lastRead
}

/** `gh auth token` reads the keyring (or GH_TOKEN) offline; a token means gh is signed in here. */
export function readGhSignIn(): Promise<LocalSignIns['gh']> {
  const now = Date.now()
  if (!ghSignIn || now - ghSignIn.at >= GH_SIGN_IN_FRESH_MS) {
    ghSignIn = { read: askGhSignIn().then((gh) => (lastRead = gh)), at: now }
  }
  return ghSignIn.read
}

let gitLogin: { read: Promise<boolean>; at: number } | null = null

/** Whether git here has a login for GitHub of its own: a helper's, or an SSH key. Asks nobody and not
 *  GitHub, so a login that no longer works counts too. */
export function hasGitLogin(): Promise<boolean> {
  const now = Date.now()
  if (!gitLogin || now - gitLogin.at >= GH_SIGN_IN_FRESH_MS) {
    gitLogin = { read: askGitLogin().catch(() => false), at: now }
  }
  return gitLogin.read
}

async function askGitLogin(): Promise<boolean> {
  const request = 'protocol=https\nhost=github.com\n\n'
  const login = await personsGit('fill', request, {
    anywhere: true,
    timeoutMs: GIT_LOGIN_TIMEOUT_MS
  })
  return login !== null || (await hasSshLogin())
}

/** SSH has been to GitHub, and its settings name a key that is there, or an agent. Keys aren't read. */
async function hasSshLogin(): Promise<boolean> {
  const ask = (program: string, ...args: string[]) =>
    runProcess({ program, args, timeoutMs: GIT_LOGIN_TIMEOUT_MS })
  if ((await ask('ssh-keygen', '-F', 'github.com')).code !== 0) {
    return false
  }
  const settings = (await ask('ssh', '-G', 'git@github.com')).stdout
  const agent = /^identityagent (.+)$/m.exec(settings)?.[1].trim()
  if (agent && agent !== 'none') {
    return true
  }
  const keys = [...settings.matchAll(/^identityfile (.+)$/gm)].map(([, file]) =>
    file.trim().replace(/^(?:~|%d)(?=\/)/, homedir())
  )
  const isThere = await Promise.all(
    keys
      .filter((file) => isAbsolute(file))
      .map((file) =>
        access(file).then(
          () => true,
          () => false
        )
      )
  )
  return isThere.includes(true)
}
