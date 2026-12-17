import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { pinnedAccountIdForLaunch } from '../../../providers/accounts/workspace-account-pin'
import {
  SYSTEM_DEFAULT_ACCOUNT_PIN,
  type AccountPinTarget
} from '../../../../shared/agent-accounts/agent-account-pin'

export type { AccountPinTarget }
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'

/** A saved host account (or System default) the launch's workspace or project pins; a WSL one
 *  falls back to the selection, since the profile router only launches on the host, and a removed
 *  one refuses the launch. */
export function claudePinnedAccountId(
  router: { savedAccount(accountId: string): ClaudeManagedAccount | undefined },
  target: AccountPinTarget | undefined
): string | null {
  const accountId = pinnedAccountIdForLaunch('claude', target, (id) =>
    Boolean(router.savedAccount(id))
  )
  if (accountId === SYSTEM_DEFAULT_ACCOUNT_PIN) {
    return accountId
  }
  const saved = accountId ? router.savedAccount(accountId) : undefined
  return saved && saved.managedAuthRuntime !== 'wsl' ? saved.id : null
}

/** A System default pin runs no account's profile. */
export function pinnedProfile<T>(pin: string, describe: (accountId: string) => T): T | null {
  return pin === SYSTEM_DEFAULT_ACCOUNT_PIN ? null : describe(pin)
}

/** Avoid rewriting an unchanged pointer on every launch. */
export function writeClaudePointerFile(path: string, home: string): void {
  if (!existsSync(path) || readFileSync(path, 'utf8') !== home) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileAtomically(path, home, { mode: 0o600 })
  }
}

export type ClaudeProjectPinRouter = {
  readonly pointerPath: string
  accountHome(accountId: string): string
  coveredBySystemDefault(accountId: string): boolean
  savedAccount(accountId: string): ClaudeManagedAccount | undefined
  routedHome(availability: 'checked', pin: string): string | null
}

/** The launch's pin, refusing one whose folder is gone, since setup would quietly recreate it. A
 *  pin System default covers runs without its folder. */
export function claudeLaunchPinnedAccountId(
  router: ClaudeProjectPinRouter,
  target: AccountPinTarget | undefined
): string | null {
  const accountId = claudePinnedAccountId(router, target)
  if (accountId) {
    // Throws when the pinned account's folder is gone.
    router.routedHome('checked', accountId)
  }
  return accountId
}

// A file, not a folder, so account-home listings of this directory skip it.
const accountPointer = (profilesDir: string, accountId: string): string =>
  join(profilesDir, `pinned-account-${accountId}`)

/** Each pinned account keeps its own pointer outside its folder, so its panes ignore the selection
 *  and removal can leave a refusal behind. Null writes the pointer of a pin that cannot run. */
export function writeClaudeProjectPointer(
  router: ClaudeProjectPinRouter,
  accountId: string | null
): string {
  const system = accountId === SYSTEM_DEFAULT_ACCOUNT_PIN
  const pointer =
    accountId === null || system
      ? join(dirname(router.pointerPath), system ? 'pinned-system-default' : 'pinned-unavailable')
      : accountPointer(dirname(router.pointerPath), accountId)
  // Empty runs System default, which a covered account's login already is; a value that names no
  // folder makes the shell's `claude` refuse rather than run another login.
  const home =
    accountId === null
      ? 'unavailable'
      : system || router.coveredBySystemDefault(accountId)
        ? ''
        : router.accountHome(accountId)
  writeClaudePointerFile(pointer, home)
  return pointer
}

/** Open panes pinned to a removed account keep its pointer, so it must refuse rather than read as
 *  empty, which runs System default. */
export function retireClaudeProjectPointer(dataRoot: string, accountId: string): void {
  const pointer = accountPointer(join(dataRoot, 'claude-profiles'), accountId)
  if (existsSync(pointer)) {
    writeClaudePointerFile(pointer, 'unavailable')
  }
}

export type ClaudeTerminalPin =
  | { accountId: string | null; pointer: string; unavailable?: false }
  | { accountId: null; pointer: string; unavailable: true }

/** A terminal still opens when its workspace's pin names a removed account or a missing folder,
 *  but its `claude` refuses instead of following the selection; a pointer that cannot be written
 *  throws for the same reason. Claude launches refuse earlier, when they prepare their account. */
export function pinnedClaudePointer(
  router: ClaudeProjectPinRouter,
  target: AccountPinTarget | undefined,
  selectionPointer: string
): ClaudeTerminalPin {
  let accountId: string | null
  try {
    accountId = claudeLaunchPinnedAccountId(router, target)
    if (!accountId) {
      return { accountId: null, pointer: selectionPointer }
    }
  } catch (error) {
    console.warn('[claude-profile] Could not use the workspace account pin:', error)
    accountId = null
  }
  const pointer = writeClaudeProjectPointer(router, accountId)
  return accountId ? { accountId, pointer } : { accountId: null, pointer, unavailable: true }
}
