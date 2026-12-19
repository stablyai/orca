import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import {
  pinnedAccountIdForLaunch,
  pinnedAccountUnavailable
} from '../../../providers/accounts/workspace-account-pin'
import {
  SYSTEM_DEFAULT_ACCOUNT_PIN,
  type AccountPinTarget
} from '../../../../shared/agent-accounts/agent-account-pin'

export type { AccountPinTarget }
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import {
  accountPointer,
  pointerEpochs,
  projectPointerFile,
  RETIRED_POINTER,
  UNREFRESHED_POINTER
} from './claude-profile-pointer-refresh'

export {
  publishClaudePointers,
  refreshInBackground,
  retireClaudeProjectPointer
} from './claude-profile-pointer-refresh'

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

/** Avoid rewriting an unchanged pointer on every launch. `keepRetired` refuses rather than
 *  overwrite a removed account's refusal, which open panes still read. */
export function writeClaudePointerFile(path: string, home: string, keepRetired = false): void {
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null
  if (keepRetired && current === RETIRED_POINTER) {
    throw pinnedAccountUnavailable('claude')
  }
  if (current !== home) {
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
  /** Registered from the start of an account's removal, so no pane publishes a live pointer then. */
  readonly removalLock: { wait(accountId: string): Promise<void> | undefined }
  /** False until the login shell's CLAUDE_CONFIG_DIR is known, which System default coverage needs. */
  readonly shellEnvResolved: boolean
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

/** A pin without its folder may run on System default, which only the login shell can tell. */
export async function resolvedLaunchPin(
  router: ClaudeProjectPinRouter,
  target: AccountPinTarget | undefined,
  shellEnvReady: Promise<unknown>
): Promise<string | null> {
  try {
    return claudeLaunchPinnedAccountId(router, target)
  } catch (error) {
    if (router.shellEnvResolved) {
      throw error
    }
    await shellEnvReady
    return claudeLaunchPinnedAccountId(router, target)
  }
}

/** Before setup, which would recreate a removed folder: a launch that waited keeps its captured
 *  account rather than re-resolving the workspace pin, so a removal meanwhile refuses it, as does a
 *  missing folder System default stopped covering meanwhile. */
export function revalidatedPin(
  router: Pick<ClaudeProjectPinRouter, 'savedAccount' | 'routedHome'>,
  pin: string | null,
  removals: { wait(accountId: string): Promise<void> | undefined }
): string | null {
  if (
    pin &&
    pin !== SYSTEM_DEFAULT_ACCOUNT_PIN &&
    (!router.savedAccount(pin) || removals.wait(pin))
  ) {
    throw pinnedAccountUnavailable('claude')
  }
  if (pin) {
    router.routedHome('checked', pin)
  }
  return pin
}

/** Each pinned account keeps its own pointer outside its folder, so its panes ignore the selection
 *  and removal can leave a refusal behind. Null writes the pointer of a pin that cannot run;
 *  `unrefreshed` refuses until the refresh after the login shell resolves. */
export function writeClaudeProjectPointer(
  router: ClaudeProjectPinRouter,
  accountId: string | null,
  unrefreshed = false
): string {
  const account = accountId !== null && accountId !== SYSTEM_DEFAULT_ACCOUNT_PIN
  if (account && router.removalLock.wait(accountId)) {
    throw pinnedAccountUnavailable('claude')
  }
  const { pointer, home } =
    unrefreshed && account
      ? {
          pointer: accountPointer(dirname(router.pointerPath), accountId),
          home: UNREFRESHED_POINTER
        }
      : projectPointerFile(router, accountId)
  // Even a check that writes nothing is newer than a refresh in flight, which must not undo it.
  pointerEpochs.set(pointer, (pointerEpochs.get(pointer) ?? 0) + 1)
  // Account ids are never reused, so a retired account pointer must keep refusing.
  writeClaudePointerFile(pointer, home, account)
  return pointer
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
  let unrefreshed = false
  try {
    accountId = claudeLaunchPinnedAccountId(router, target)
    if (!accountId) {
      return { accountId: null, pointer: selectionPointer }
    }
  } catch (error) {
    // Coverage by System default is unknown until the login shell resolves; its refresh decides.
    accountId = router.shellEnvResolved ? null : unrefreshedPin(router, target)
    unrefreshed = accountId !== null
    if (!unrefreshed) {
      console.warn('[claude-profile] Could not use the workspace account pin:', error)
    }
  }
  // The pin's own pointer, else the one that refuses; a retired account pointer refuses its write.
  let failure: unknown
  for (const candidate of accountId ? [accountId, null] : [null]) {
    try {
      const pointer = writeClaudeProjectPointer(
        router,
        candidate,
        unrefreshed && candidate !== null
      )
      return candidate
        ? { accountId: candidate, pointer }
        : { accountId: null, pointer, unavailable: true }
    } catch (error) {
      failure = error
      if (candidate) {
        // The shell still opens; its `claude` refuses rather than run another login.
        console.warn('[claude-profile] Could not publish the pinned account pointer:', error)
      }
    }
  }
  throw failure
}

function unrefreshedPin(
  router: ClaudeProjectPinRouter,
  target: AccountPinTarget | undefined
): string | null {
  try {
    const accountId = claudePinnedAccountId(router, target)
    return accountId && accountId !== SYSTEM_DEFAULT_ACCOUNT_PIN ? accountId : null
  } catch {
    return null
  }
}
