import { join } from 'node:path'
import {
  isLinkedDirectory,
  type MergedDirectoryLinkArgs,
  type PendingDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { HISTORY_DIRECTORIES, sharedDirectoryNames } from './codex-account-history-fastpath'
import { startCodexThreadLockProbe, WRITER_LOCKS } from './codex-thread-writer-locks'

export type HistoryLinkPublication = Pick<MergedDirectoryLinkArgs, 'checkLink' | 'deferMerge'>

export async function isCodexAccountHistoryLinked(accountHome: string, storeHome: string) {
  const linked = await Promise.all(
    [...HISTORY_DIRECTORIES].map((name) =>
      isLinkedDirectory(join(accountHome, name), join(storeHome, name))
    )
  )
  return linked.every(Boolean)
}

export async function publishHistoryLinks(
  {
    accountHome,
    storeHome,
    assertStoreCurrent
  }: {
    accountHome: string
    storeHome: string
    assertStoreCurrent?: () => Promise<void>
  },
  link: (name: string, publication?: HistoryLinkPublication) => Promise<unknown>,
  onWarning: (error: unknown) => void
): Promise<'busy' | 'no-helper' | 'private' | 'linked'> {
  const names = await sharedDirectoryNames(storeHome, accountHome)
  const merge = async (name: string, publication?: HistoryLinkPublication) => {
    await assertStoreCurrent?.()
    try {
      await link(name, publication)
    } catch (error) {
      onWarning(error)
    }
  }
  // Both transcript directories must be checked or retracted before a writer can take a lock.
  const locks = join(storeHome, WRITER_LOCKS)
  const needsHold =
    !!assertStoreCurrent && !(await isCodexAccountHistoryLinked(accountHome, storeHome))
  const hold = needsHold ? await startCodexThreadLockProbe([locks], true) : null
  if (needsHold && hold?.answer !== 'ready') {
    await assertStoreCurrent?.()
    return hold?.answer === 'unavailable' ? 'no-helper' : 'busy'
  }
  const pending: PendingDirectoryLink[] = []
  const checkLink = async () => {
    const coordinated = await isLinkedDirectory(join(accountHome, WRITER_LOCKS), locks)
    await assertStoreCurrent?.()
    if (!coordinated || hold?.answer !== 'ready' || !hold.stillHeld()) {
      throw new Error('Lost Codex writer coordination during history sharing')
    }
  }
  const publication: HistoryLinkPublication | undefined = assertStoreCurrent
    ? { checkLink, deferMerge: (entry) => pending.push(entry) }
    : undefined
  const rollback = async () => {
    for (const entry of pending.toReversed()) {
      await entry.rollback().catch(onWarning)
    }
  }
  try {
    for (const name of HISTORY_DIRECTORIES) {
      await merge(name, publication)
    }
    if (hold) {
      const linked = await isCodexAccountHistoryLinked(accountHome, storeHome)
      await checkLink()
      if (!linked) {
        await rollback()
        return 'private'
      }
    }
  } catch (error) {
    await rollback()
    throw error
  } finally {
    if (hold?.answer === 'ready') {
      await hold.release()
    }
  }
  for (const entry of pending) {
    await assertStoreCurrent?.()
    await entry.merge().catch(onWarning)
  }
  for (const name of names) {
    if (!HISTORY_DIRECTORIES.has(name)) {
      await merge(name)
    }
  }
  return (await isCodexAccountHistoryLinked(accountHome, storeHome)) ? 'linked' : 'private'
}
