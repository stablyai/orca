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
}

/** Each pinned account keeps its own pointer beside its folder, so its panes ignore the selection
 *  and the pointer goes away with the account. */
export function writeClaudeProjectPointer(
  router: ClaudeProjectPinRouter,
  accountId: string
): string {
  const system = accountId === SYSTEM_DEFAULT_ACCOUNT_PIN
  const pointer = system
    ? join(dirname(router.pointerPath), 'pinned-system-default')
    : join(dirname(router.accountHome(accountId)), 'project-pointer')
  // An empty pointer runs System default, which a covered account's login already is.
  const home =
    system || router.coveredBySystemDefault(accountId) ? '' : router.accountHome(accountId)
  writeClaudePointerFile(pointer, home)
  return pointer
}

/** A pin that cannot be written falls back to the selection rather than block a terminal. */
export function pinnedClaudePointer(
  router: ClaudeProjectPinRouter,
  target: AccountPinTarget | undefined,
  selectionPointer: string
): { accountId: string | null; pointer: string } {
  const accountId = claudePinnedAccountId(router, target)
  if (!accountId) {
    return { accountId: null, pointer: selectionPointer }
  }
  try {
    return { accountId, pointer: writeClaudeProjectPointer(router, accountId) }
  } catch (error) {
    console.warn('[claude-profile] Could not pin the workspace account:', error)
    return { accountId: null, pointer: selectionPointer }
  }
}
