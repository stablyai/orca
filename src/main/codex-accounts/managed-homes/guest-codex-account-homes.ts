import { readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import {
  readHostCodexManagedHomeVerdict,
  resolveHostCodexManagedHomeVerdict
} from './host-codex-managed-home-ownership'

// Guest homes use $HOME/<root>/<accountId>/home with an account-ID ownership marker.
export const GUEST_CODEX_ACCOUNTS_ROOT_SEGMENTS = ['.local', 'share', 'orca', 'codex-accounts']

function guestCodexAccountsRoot(home: string): string {
  return join(home, ...GUEST_CODEX_ACCOUNTS_ROOT_SEGMENTS)
}

function guestCodexHomeOwnershipOptions(candidate: string | undefined, home: string) {
  const raw = candidate?.trim()
  if (!raw?.startsWith('/')) {
    return null
  }
  const path = resolve(raw)
  const root = guestCodexAccountsRoot(home)
  // Reject foreign wire paths lexically before a stat can block on a stalled mount.
  if (basename(path) !== 'home' || dirname(dirname(path)) !== resolve(root)) {
    return null
  }
  return {
    candidatePath: path,
    managedAccountsRoot: root,
    systemCodexHomePath: getSystemCodexHomePath(),
    expectedAccountId: basename(dirname(path))
  }
}

export function resolveGuestCodexAccountHome(
  candidate: string | undefined,
  home: string = homedir()
): string | null {
  const options = guestCodexHomeOwnershipOptions(candidate, home)
  if (!options) {
    return null
  }
  const verdict = resolveHostCodexManagedHomeVerdict(options)
  return verdict.kind === 'owned' ? verdict.homePath : null
}

export async function resolveGuestCodexAccountHomeAsync(
  candidate: string | undefined,
  home: string = homedir()
): Promise<string | null> {
  const options = guestCodexHomeOwnershipOptions(candidate, home)
  if (!options) {
    return null
  }
  const verdict = await readHostCodexManagedHomeVerdict(options)
  return verdict.kind === 'owned' ? verdict.homePath : null
}

/** Returns synchronously when `candidate` is not under the guest accounts root, else verifies async. */
export function resolveGuestCodexAccountHomeNonBlocking(
  candidate: string | undefined,
  home: string = homedir()
): string | null | Promise<string | null> {
  const options = guestCodexHomeOwnershipOptions(candidate, home)
  if (!options) {
    return null
  }
  return readHostCodexManagedHomeVerdict(options).then((verdict) =>
    verdict.kind === 'owned' ? verdict.homePath : null
  )
}

export function listGuestCodexAccountHomes(home: string = homedir()): string[] {
  const root = guestCodexAccountsRoot(home)
  let accountIds: string[]
  try {
    accountIds = readdirSync(root)
  } catch {
    return []
  }
  const homes: string[] = []
  for (const accountId of accountIds) {
    const accountHome = resolveGuestCodexAccountHome(join(root, accountId, 'home'), home)
    if (accountHome) {
      homes.push(accountHome)
    }
  }
  return homes
}

export async function listGuestCodexAccountHomesAsync(home: string = homedir()): Promise<string[]> {
  const root = guestCodexAccountsRoot(home)
  const homes: string[] = []
  for (const accountId of await readdir(root).catch(() => [])) {
    const owned = await resolveGuestCodexAccountHomeAsync(join(root, accountId, 'home'), home)
    if (owned) {
      homes.push(owned)
    }
  }
  return homes
}
