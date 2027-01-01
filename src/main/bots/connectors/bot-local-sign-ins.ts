// Whether this computer is signed in to the tools a bot works as its owner with: gh, and a Linear key.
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

let ghSignIn: { read: Promise<LocalSignIns['gh']>; at: number } | null = null

async function askGhSignIn(): Promise<LocalSignIns['gh']> {
  try {
    const { stdout } = await ghExecFileAsync(['auth', 'token'], { timeout: GH_TOKEN_TIMEOUT_MS })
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

/** The account gh works as on github.com here, read from its settings without asking GitHub; null
 *  while a token in the environment decides it. */
export async function readGhLogin(): Promise<string | null> {
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    return null
  }
  return await ghExecFileAsync(['config', 'get', 'user', '-h', 'github.com'], {
    timeout: GH_TOKEN_TIMEOUT_MS
  }).then(
    ({ stdout }) => stdout.trim() || null,
    () => null
  )
}

/** `gh auth token` reads the keyring (or GH_TOKEN) offline; a token means gh is signed in here. */
export function readGhSignIn(): Promise<LocalSignIns['gh']> {
  const now = Date.now()
  if (!ghSignIn || now - ghSignIn.at >= GH_SIGN_IN_FRESH_MS) {
    ghSignIn = { read: askGhSignIn(), at: now }
  }
  return ghSignIn.read
}
