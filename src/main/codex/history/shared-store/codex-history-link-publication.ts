import { recordHistoryStoreBeforeLinking } from './codex-account-history-store-provenance'
import { join } from 'node:path'
import {
  MERGE_PENDING_SUFFIX,
  isLinkedDirectory,
  type MergedDirectoryLinkArgs,
  type PendingDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { HISTORY_DIRECTORIES } from './codex-account-history-fastpath'
import {
  startCodexThreadLockProbe,
  WRITER_LOCKS,
  type CodexWriterHold,
  keepsThreadLock
} from './codex-thread-writer-locks'

export type HistoryLinkPublication = Pick<
  MergedDirectoryLinkArgs,
  'checkLink' | 'deferMerge' | 'stage'
>

export async function isCodexAccountHistoryLinked(accountHome: string, storeHome: string) {
  const linked = await Promise.all(
    [...HISTORY_DIRECTORIES].map((name) =>
      isLinkedDirectory(join(accountHome, name), join(storeHome, name))
    )
  )
  return linked.every(Boolean)
}

type HistoryHomes = {
  accountHome: string
  storeHome: string
  assertStoreCurrent?: () => Promise<void>
}

type Link = (name: string, publication?: HistoryLinkPublication) => Promise<unknown>
export type HistoryLinkResult = 'busy' | 'no-helper' | 'private' | 'linked'

export async function publishHistoryLinks(
  homes: HistoryHomes,
  link: Link,
  onWarning: (error: unknown) => void,
  moving?: CodexWriterHold
): Promise<HistoryLinkResult> {
  const { accountHome, storeHome, assertStoreCurrent } = homes
  const accountLocks = join(accountHome, WRITER_LOCKS)
  const locks = join(storeHome, WRITER_LOCKS)
  if (!(await isLinkedDirectory(accountLocks, locks))) {
    return 'private'
  }
  if (await keepsThreadLock(accountLocks + MERGE_PENDING_SUFFIX)) {
    return 'busy'
  }
  await assertStoreCurrent?.()
  await recordHistoryStoreBeforeLinking(accountHome, storeHome)
  // After an earlier interrupted move both paths name the same lock. Never lock it twice.
  const recovering =
    assertStoreCurrent && !moving && !(await isCodexAccountHistoryLinked(accountHome, storeHome))
  const probe = recovering
    ? await startCodexThreadLockProbe([accountLocks], true, [], undefined, [], {
        history: { accountHome, storeHome }
      })
    : null
  if (recovering && probe?.answer !== 'ready') {
    await assertStoreCurrent?.()
    return probe?.answer === 'unavailable' ? 'no-helper' : 'busy'
  }
  const hold = probe?.answer === 'ready' ? probe : moving
  const requireHold = async () => {
    const coordinated = await isLinkedDirectory(accountLocks, locks)
    await assertStoreCurrent?.()
    if (!coordinated || !hold?.stillHeld()) {
      throw new Error('Lost Codex writer coordination during history sharing')
    }
    return hold
  }
  const pending = new Map<string, PendingDirectoryLink>()
  try {
    for (const name of HISTORY_DIRECTORIES) {
      await assertStoreCurrent?.()
      const publication: HistoryLinkPublication | undefined = assertStoreCurrent
        ? {
            checkLink: async () => {
              await requireHold()
            },
            stage: hold && {
              path: hold.stagePath,
              publish: () => hold.historyLink('publish', name)
            },
            deferMerge: (entry) => pending.set(name, entry)
          }
        : undefined
      try {
        await link(name, publication)
      } catch (error) {
        onWarning(error)
      }
    }
    const linked = await isCodexAccountHistoryLinked(accountHome, storeHome)
    await assertStoreCurrent?.()
    if (!linked) {
      return 'private'
    }
    // A committed directory stays linked. All remaining directories are still reversible.
    for (const [name, entry] of pending) {
      await requireHold()
      await entry.merge()
      const owner = await requireHold()
      await owner.historyLink('commit', name)
      pending.delete(name)
    }
    return 'linked'
  } finally {
    try {
      for (const entry of [...pending.values()].toReversed()) {
        await entry.rollback().catch(onWarning)
      }
    } finally {
      if (probe?.answer === 'ready') {
        await probe.release()
      }
    }
  }
}
