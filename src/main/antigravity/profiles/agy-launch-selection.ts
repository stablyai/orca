import type { AntigravityNativeCredential } from '../native-credential-codec'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { pendingLogins, vaultFile, waiting } from './antigravity-profile-upgrade'
import {
  type ProfileAccounts,
  profileAccounts,
  readManagedLogin,
  selectedRow,
  SIGN_IN_AGAIN
} from './antigravity-profile-accounts'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { privateEntry } from '../antigravity-private-file'
import { linkMcpLogin } from './agy-mcp-login'
import {
  assertCommitted,
  requireAntigravityProfile,
  antigravityProfileDir,
  antigravityProfileAppDataDir
} from './antigravity-profile-paths'

const launches = new InFlightPromiseDedupe<string | null>(0)
export class PublicationPending extends Error {}
async function awaitPublication(data: string, id?: string) {
  const { load, ptr } = profileAccounts(data)
  for (let attempt = 0; attempt <= 20; attempt++) {
    const state = await load()
    if (state && !state.byId.get(id ?? state.selectedAccountId ?? '')?.pending) {
      return state
    }
    if (
      !attempt &&
      !state &&
      !id &&
      !(await privateEntry(ptr)) &&
      !(await privateEntry(vaultFile(data)))
    ) {
      return null
    }
    if (attempt < 20) {
      await delay(50)
    }
  }
  throw new PublicationPending(waiting)
}

function launchAccounts(data: string, retry: boolean) {
  return hasSecretStore() ? profileAccounts(data).read(retry) : awaitPublication(data)
}

export const isAgyCredentialSignedIn = (
  parsed: Pick<AntigravityNativeCredential, 'refreshToken' | 'accessTokenExpiresAt'>,
  now: number
): boolean =>
  Boolean(parsed.refreshToken) ||
  parsed.accessTokenExpiresAt === null ||
  parsed.accessTokenExpiresAt > now

export const challenges = new Map<string, { updatedAt: number; at: number }>()
export const forgetChallenge = (dir: string) => challenges.delete(dir)
export const profileChallenged = (dir: string, updatedAt: number) =>
  challenges.get(dir)?.updatedAt === updatedAt
export async function rejectedProfiles(ledger?: string) {
  const store = profileAccounts()
  const rows = ledger ? await store.ledgerAt(ledger) : await store.signedOut()
  const times = new Map(rows.map(([id, time]) => [id, time]))
  return (row: ProfileAccounts['accounts'][number]) =>
    times.get(row.id) === row.updatedAt ||
    profileChallenged(antigravityProfileDir(getProfileUserDataPath(), row.id), row.updatedAt)
}

let authRevision = 0
export const advanceProfileAuth = () => ++authRevision
type Answer = 'signedIn' | 'signedOut' | 'unknown' | null
const checks = new InFlightPromiseDedupe<Answer>(0)
export const loginRevision = () =>
  agyProfileRoutingEnabled() ? AGY_HOST_SELECTION.selectionRevision() + authRevision : null

// The background probe and detection can resolve the same launch home at different times.
export function signInSnapshot() {
  let last: { home: string; revision: number | null; answer: Promise<Answer> } | undefined
  return (home: string) => {
    const revision = loginRevision()
    if (!last || last.home !== home || last.revision !== revision) {
      last = { home, revision, answer: selectedAgySignIn(home) }
    }
    return last.answer
  }
}

/** Only System default may consult the computer login. Leave pending imports untouched. */
export async function selectedAgySignIn(home: string): Promise<Answer> {
  if (!agyProfileRoutingEnabled()) {
    return null
  }
  try {
    const data = getProfileUserDataPath()
    return await checks.run(JSON.stringify([data, home, loginRevision()]), () =>
      readSignIn(data, home)
    )
  } catch {
    return 'unknown'
  }
}

async function readSignIn(data: string, home: string): Promise<Answer> {
  const state = await launchAccounts(data, false)
  const row = state && selectedRow(state)
  if (!state || !row) {
    return null
  }
  if (row.needsReauth) {
    return 'signedOut'
  }
  if (row.retiring) {
    return 'unknown'
  }
  if ((await rejectedProfiles())(row)) {
    return 'signedOut'
  }
  const login = row.pending
    ? await pendingLogins(data, state, true)(row.id)
    : (await readManagedLogin(state, row.id, home, data, false)).login
  return !login ? 'unknown' : isAgyCredentialSignedIn(login, Date.now()) ? 'signedIn' : 'signedOut'
}

async function launch(data: string, home: string, retry: boolean) {
  const { locked, load, publish } = profileAccounts(data)
  if (!(await launchAccounts(data, retry))) {
    return null
  }
  return locked(async () => {
    const state = await load()
    assert(state, waiting)
    await publish(state)
    return state.selectedAccountId
  }, home)
}

export const selectedAgyAccountId = (data: string, userHome = homedir(), retry = true) =>
  launches.run(data, () => launch(data, userHome, retry))

export async function pinnedProfile(data: string, id: string, home: string, retry = true) {
  if (!agyProfileRoutingEnabled()) {
    return requireAntigravityProfile(data, id, home)
  }
  const store = profileAccounts(data)
  const state = hasSecretStore() ? await store.read(retry) : await awaitPublication(data, id)
  const row = state?.byId.get(id)
  assert(row && !row.retiring, 'Antigravity profile is unavailable.')
  assert(!row.needsReauth, SIGN_IN_AGAIN)
  if (row.pending) {
    await store.fill(id)
  }
  const dir = await requireAntigravityProfile(data, id, home)
  await assertCommitted(dir)
  await linkMcpLogin(home, antigravityProfileAppDataDir(dir), () =>
    requireAntigravityProfile(data, id, home)
  )
  return dir
}

export function interactive(argv: string[]) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      break
    }
    if (/^--?(?:p|print|prompt|help|h|version|v|hub|input-format|output-format)(?:=|$)/.test(arg)) {
      return false
    }
    if (
      /^--?(?:i|prompt-interactive|model|agent|add-dir|effort|conversation|r|resume|project|new-project|mode|settings|log-file)$/.test(
        arg
      )
    ) {
      i++
    } else if (
      /^(?:acp|agents?|changelog|conversations|help|install|login|logout|mcp|mic-serve|models|plugins?|remote-control|server|update|usage|version)$/.test(
        arg
      )
    ) {
      return false
    }
  }
  return true
}
