import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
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

// A file, not a folder, so account-home listings of this directory skip it.
const ACCOUNT_POINTER_PREFIX = 'pinned-account-'
const accountPointer = (profilesDir: string, accountId: string): string =>
  join(profilesDir, `${ACCOUNT_POINTER_PREFIX}${accountId}`)

const RETIRED_POINTER = 'unavailable'
// Not absolute, so the shell's `claude` refuses; unlike a retired pointer, the next refresh replaces it.
const UNREFRESHED_POINTER = 'unrefreshed'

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

/** Before setup, which would recreate a removed folder: a launch that waited keeps its captured
 *  account rather than re-resolving the workspace pin, so a removal meanwhile refuses it. */
export function revalidatedPin(
  router: Pick<ClaudeProjectPinRouter, 'savedAccount'>,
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
  return pin
}

/** The pointer a pinned account's panes read and the home it should name. Null names the pointer
 *  of a pin that cannot run. */
function projectPointerFile(
  router: ClaudeProjectPinRouter,
  accountId: string | null
): { pointer: string; home: string } {
  const system = accountId === SYSTEM_DEFAULT_ACCOUNT_PIN
  const pointer =
    accountId === null || system
      ? join(dirname(router.pointerPath), system ? 'pinned-system-default' : 'pinned-unavailable')
      : accountPointer(dirname(router.pointerPath), accountId)
  // Empty runs System default, which a covered account's login already is; a value that names no
  // folder makes the shell's `claude` refuse rather than run another login.
  const home =
    accountId === null
      ? RETIRED_POINTER
      : system || router.coveredBySystemDefault(accountId)
        ? ''
        : router.accountHome(accountId)
  return { pointer, home }
}

/** Each pinned account keeps its own pointer outside its folder, so its panes ignore the selection
 *  and removal can leave a refusal behind. Null writes the pointer of a pin that cannot run. */
export function writeClaudeProjectPointer(
  router: ClaudeProjectPinRouter,
  accountId: string | null
): string {
  const { pointer, home } = projectPointerFile(router, accountId)
  // Account ids are never reused, so a retired account pointer must keep refusing.
  writeClaudePointerFile(
    pointer,
    home,
    accountId !== null && accountId !== SYSTEM_DEFAULT_ACCOUNT_PIN
  )
  return pointer
}

// Retiring and refreshing a pointer read it before writing, so each pointer's writes run in turn.
const pointerQueues = new Map<string, Promise<unknown>>()
function serializePointer<T>(pointer: string, run: () => Promise<T>): Promise<T> {
  const next = (pointerQueues.get(pointer) ?? Promise.resolve()).catch(() => {}).then(run)
  pointerQueues.set(pointer, next)
  void next
    .catch(() => {})
    .finally(() => {
      if (pointerQueues.get(pointer) === next) {
        pointerQueues.delete(pointer)
      }
    })
  return next
}

async function readPointer(pointer: string): Promise<string | null> {
  try {
    return await readFile(pointer, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Open panes reread their account's pointer, so a System default login change must reach it
 *  whenever the selection pointer is refreshed. Retired pointers keep their refusal, except that
 *  `reconcileRetired` restores a saved, usable account's: a removal that retired it never finished. */
export async function refreshPinnedClaudePointers(
  router: ClaudeProjectPinRouter,
  reconcileRetired?: { removing(accountId: string): unknown }
): Promise<void> {
  const profilesDir = dirname(router.pointerPath)
  const names = await readdir(profilesDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  })
  for (const name of names) {
    const accountId = name.slice(ACCOUNT_POINTER_PREFIX.length)
    if (!name.startsWith(ACCOUNT_POINTER_PREFIX) || !router.savedAccount(accountId)) {
      continue
    }
    const pointer = join(profilesDir, name)
    await serializePointer(pointer, async () => {
      try {
        const current = await readFile(pointer, 'utf8')
        const { home } = projectPointerFile(router, accountId)
        const retired =
          current === RETIRED_POINTER &&
          !(
            reconcileRetired &&
            (await retiredByUnfinishedRemoval(router, accountId, reconcileRetired))
          )
        if (!retired && current !== home) {
          await writePluginFileAtomically(pointer, home, { mode: 0o600 })
        }
      } catch (error) {
        console.warn('[claude-profile] Could not refresh a pinned account pointer:', error)
        await refuseUnrefreshedPointer(pointer)
      }
    })
  }
}

const reconciledRouters = new WeakSet<ClaudeProjectPinRouter>()

/** Writes the selection pointer, then refreshes pinned ones, which panes read instead, even when
 *  the selection write fails. The first refresh since start also restores pointers a removal
 *  retired but never finished. */
export function publishClaudePointers(
  router: ClaudeProjectPinRouter,
  removals: { wait(accountId: string): unknown },
  writeSelection: () => void
): Promise<void> {
  const reconcile = !reconciledRouters.has(router)
  reconciledRouters.add(router)
  const refreshPinned = (): Promise<void> =>
    refreshPinnedClaudePointers(
      router,
      reconcile ? { removing: (accountId) => removals.wait(accountId) } : undefined
    )
  try {
    writeSelection()
  } catch (error) {
    refreshInBackground(refreshPinned())
    throw error
  }
  return refreshPinned()
}

async function retiredByUnfinishedRemoval(
  router: ClaudeProjectPinRouter,
  accountId: string,
  removals: { removing(accountId: string): unknown }
): Promise<boolean> {
  if (removals.removing(accountId)) {
    return false
  }
  if (router.coveredBySystemDefault(accountId)) {
    return true
  }
  return stat(router.accountHome(accountId)).then(
    (folder) => folder.isDirectory(),
    () => false
  )
}

export function refreshInBackground(refresh: Promise<void> | null): void {
  refresh?.catch((error: unknown) => {
    console.warn('[claude-profile] Could not refresh the pinned account pointers:', error)
  })
}

/** A stale empty pointer would run whatever System default became, so open panes refuse until the
 *  next refresh. A stale home still names the pinned account, so only an empty one is replaced, in
 *  place (the atomic rename is what may have failed) and without truncating. */
async function refuseUnrefreshedPointer(pointer: string): Promise<void> {
  try {
    const handle = await open(pointer, 'r+')
    try {
      if ((await handle.stat()).size === 0) {
        await handle.write(UNREFRESHED_POINTER, 0)
      }
    } finally {
      await handle.close()
    }
  } catch (error) {
    console.warn('[claude-profile] Could not mark a pinned account pointer unrefreshed:', error)
  }
}

/** Open panes pinned to a removed account keep its pointer, so it must refuse rather than read as
 *  empty, which runs System default. Returns a restore for a removal that then fails. */
export function retireClaudeProjectPointer(
  dataRoot: string,
  accountId: string
): Promise<() => Promise<void>> {
  const pointer = accountPointer(join(dataRoot, 'claude-profiles'), accountId)
  return serializePointer(pointer, async () => {
    const previous = await readPointer(pointer)
    if (previous === null) {
      return async () => {}
    }
    if (previous !== RETIRED_POINTER) {
      await writePluginFileAtomically(pointer, RETIRED_POINTER, { mode: 0o600 })
    }
    return () =>
      serializePointer(pointer, async () => {
        if ((await readPointer(pointer)) !== previous) {
          await writePluginFileAtomically(pointer, previous, { mode: 0o600 })
        }
      })
  })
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
  // The pin's own pointer, else the one that refuses; a retired account pointer refuses its write.
  let failure: unknown
  for (const candidate of accountId ? [accountId, null] : [null]) {
    try {
      const pointer = writeClaudeProjectPointer(router, candidate)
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
