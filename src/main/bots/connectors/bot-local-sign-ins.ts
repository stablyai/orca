// Whether this computer is signed in to the tools a bot works as its owner with: gh, and a Linear key.
import { createHash } from 'node:crypto'
import type { LocalSignIns } from '#shared/bots/connectors/bot-connectors-view'
import {
  GH_NOT_LOGGED_IN,
  isHostCommandMissing
} from '../../git/command-runner/hosted-cli/github-cli-host-fallback'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'

const GH_TOKEN_TIMEOUT_MS = 5_000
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

/** The login gh is signed in with here now, not as last read: null for none, '' where it can't be read. */
export async function ghLoginNow(): Promise<string | null> {
  const gh = await askGhSignIn()
  return gh === 'signed-out' || gh === 'missing' ? null : ((await readGhLogin()) ?? '')
}
