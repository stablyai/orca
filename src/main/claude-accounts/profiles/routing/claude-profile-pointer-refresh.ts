import { randomUUID } from 'node:crypto'
import { open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import {
  renameFileWithWindowsRetry,
  retryWindowsRenameWithBackoff
} from '../../../../shared/file-write/windows-retry-file-operations'
import { SYSTEM_DEFAULT_ACCOUNT_PIN } from '../../../../shared/agent-accounts/agent-account-pin'
import type { ClaudeProjectPinRouter } from './claude-profile-project-pin'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'

// A file, not a folder, so account-home listings of this directory skip it.
export const ACCOUNT_POINTER_PREFIX = 'pinned-account-'
export const accountPointer = (profilesDir: string, accountId: string): string =>
  join(profilesDir, `${ACCOUNT_POINTER_PREFIX}${accountId}`)

export const RETIRED_POINTER = 'unavailable'
// Not absolute, so the shell's `claude` refuses; unlike a retired pointer, the next refresh replaces it.
export const UNREFRESHED_POINTER = 'unrefreshed'

/** The pointer a pinned account's panes read and the home it should name. Null names the pointer
 *  of a pin that cannot run. */
export function projectPointerFile(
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

// Bumped by every synchronous publication, so an async refresh in flight never undoes a newer one.
export const pointerEpochs = new Map<string, number>()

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
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** The home a refresh may publish: a missing account folder refuses until a later refresh finds it,
 *  since the shell's `claude` would otherwise create it and run without a login. */
async function refreshedHome(router: ClaudeProjectPinRouter, accountId: string): Promise<string> {
  const { home } = projectPointerFile(router, accountId)
  if (home === '' || home === RETIRED_POINTER) {
    return home
  }
  const present = await stat(home).then(
    (folder) => folder.isDirectory(),
    () => false
  )
  return present ? home : UNREFRESHED_POINTER
}

/** Open panes reread their account's pointer, so a System default login change must reach it
 *  whenever the selection pointer is refreshed. Retired pointers keep their refusal, except that
 *  `reconcileRetired` restores a saved, usable account's: a removal that retired it never finished.
 *  Resolves false when some pointer could not be checked, so reconciliation can run again. */
export async function refreshPinnedClaudePointers(
  router: ClaudeProjectPinRouter,
  reconcileRetired?: { removing(accountId: string): unknown }
): Promise<boolean> {
  const profilesDir = dirname(router.pointerPath)
  let complete = true
  // Launches need only their own pointers; the next publication retries this scan.
  const names = await readdir(profilesDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      complete = false
      console.warn('[claude-profile] Could not list the pinned account pointers:', error)
    }
    return []
  })
  for (const name of names) {
    const accountId = name.slice(ACCOUNT_POINTER_PREFIX.length)
    if (!name.startsWith(ACCOUNT_POINTER_PREFIX) || !router.savedAccount(accountId)) {
      continue
    }
    const pointer = join(profilesDir, name)
    await serializePointer(pointer, async () => {
      // Taken before the read, so a publication after it is never overwritten by what this read.
      let epoch = pointerEpochs.get(pointer)
      try {
        const current = await readFile(pointer, 'utf8')
        // Coverage by System default is unknown until the login shell resolves.
        if (current === UNREFRESHED_POINTER && !router.shellEnvResolved) {
          return
        }
        const retired =
          current === RETIRED_POINTER &&
          !(
            reconcileRetired &&
            (await retiredByUnfinishedRemoval(router, accountId, reconcileRetired))
          )
        let found = current
        let home = await refreshedHome(router, accountId)
        while (!retired && found !== home) {
          const since = epoch
          const commit = (temporary: string): boolean =>
            renameFileWithWindowsRetry(
              temporary,
              pointer,
              () => pointerEpochs.get(pointer) === since,
              1
            )
          if (await publishUnlessNewer(pointer, home, commit)) {
            break
          }
          // A launch published meanwhile; recheck from what it wrote.
          epoch = pointerEpochs.get(pointer)
          found = await readFile(pointer, 'utf8')
          home = await refreshedHome(router, accountId)
        }
      } catch (error) {
        complete = false
        console.warn('[claude-profile] Could not refresh a pinned account pointer:', error)
        await refuseUnrefreshedPointer(pointer, epoch)
      }
    })
  }
  return complete
}

// Bumped when a failed removal could not restore its pointer, so the next publication reconciles again.
let reconcileGeneration = 0
const reconciledRouters = new WeakMap<ClaudeProjectPinRouter, number>()

export function reconcileRetiredPointersAgain(): void {
  reconcileGeneration += 1
}

/** Writes the selection pointer, then refreshes pinned ones, which panes read instead, even when
 *  the selection write fails. The first refresh once the login shell resolves also restores
 *  pointers a removal retired but never finished. */
export function publishClaudePointers(
  router: ClaudeProjectPinRouter,
  removals: { wait(accountId: string): unknown; removed(accountId: string): boolean },
  writeSelection: () => void
): Promise<void> {
  const reconcile = router.shellEnvResolved && reconciledRouters.get(router) !== reconcileGeneration
  if (reconcile) {
    reconciledRouters.set(router, reconcileGeneration)
  }
  const refreshPinned = async (): Promise<void> => {
    const complete = await refreshPinnedClaudePointers(
      router,
      reconcile
        ? { removing: (accountId) => removals.wait(accountId) || removals.removed(accountId) }
        : undefined
    ).catch((error: unknown) => {
      if (reconcile) {
        reconciledRouters.delete(router)
      }
      throw error
    })
    // An unchecked pointer may still be one an unfinished removal retired; the next publication retries.
    if (reconcile && !complete) {
      reconciledRouters.delete(router)
    }
  }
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
  // Only a proven-missing folder keeps the refusal; any other failure leaves reconciliation incomplete.
  return stat(router.accountHome(accountId)).then(
    (folder) => folder.isDirectory(),
    (error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
  )
}

/** `commit` checks the epoch and renames in one synchronous step, like a launch's publication, so a
 *  newer one is never overwritten by this older route, even briefly; Windows retry waits are async. */
async function publishUnlessNewer(
  pointer: string,
  home: string,
  commit: (temporary: string) => boolean
): Promise<boolean> {
  const temporary = `${pointer}.${process.pid}.${randomUUID()}.tmp`
  let published = false
  try {
    await writeFile(temporary, home, { encoding: 'utf8', mode: 0o600 })
    published = await retryWindowsRenameWithBackoff(() => commit(temporary))
    return published
  } finally {
    if (!published) {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }
}

export function refreshInBackground(refresh: Promise<void> | null): void {
  refresh?.catch((error: unknown) => {
    console.warn('[claude-profile] Could not refresh the pinned account pointers:', error)
  })
}

/** A stale empty pointer would run whatever System default became, so open panes refuse until the
 *  next refresh, unless a launch published since. A stale home still names the pinned account, so only an empty one is replaced, in
 *  place (the atomic rename is what may have failed) and without truncating. */
async function refuseUnrefreshedPointer(pointer: string, epoch: number | undefined): Promise<void> {
  try {
    const handle = await open(pointer, 'r+')
    try {
      // Checked as the write is issued: an empty route a launch published since is legitimate.
      if ((await handle.stat()).size === 0 && pointerEpochs.get(pointer) === epoch) {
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
 *  empty, which runs System default. Returns a restore for a removal that then fails: the route may
 *  have changed meanwhile, so it refuses until the next refresh writes the account's checked one. */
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
        const restored = previous === RETIRED_POINTER ? previous : UNREFRESHED_POINTER
        if ((await readPointer(pointer)) !== restored) {
          await writePluginFileAtomically(pointer, restored, { mode: 0o600 })
        }
      })
  })
}
