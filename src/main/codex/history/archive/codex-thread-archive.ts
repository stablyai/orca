import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { sleep } from '#shared/timers/sleep'
import { readOwnedHostCodexManagedHome } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { listHostCodexRolloutHomeSources } from '../cleanup/codex-host-rollout-homes'
import { findCodexArchivedRollout } from '../rollouts/codex-store-rollout'
import {
  forgetArchivedWorkerThread,
  noteArchivedWorkerThreadMoved,
  recordArchivedWorkerThread
} from './codex-archived-worker-threads'
import { runCodexThreadCommand } from './codex-thread-command'

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Codex refuses while the closing agent still holds the thread's writer lock.
const ARCHIVE_RETRY_DELAYS_MS = [0, 2_000, 10_000] as const

type ArchiveJob = { cancelled: boolean; running: Promise<boolean> | null }

const jobs = new Map<string, ArchiveJob>()
let queue: Promise<void> = Promise.resolve()

/**
 * Archives a finished thread in the background, so the ChatGPT app stops listing it. It runs in the
 * user's own home because that is the list the app reads; account homes share its rollouts.
 */
export function archiveCodexThreadSoon(threadId: string): void {
  const id = threadId.toLowerCase()
  if (!THREAD_ID.test(id) || jobs.has(id)) {
    return
  }
  const job: ArchiveJob = { cancelled: false, running: null }
  jobs.set(id, job)
  void archiveOrForget(id, job).finally(() => {
    if (jobs.get(id) === job) {
      jobs.delete(id)
    }
  })
}

async function archiveOrForget(threadId: string, job: ArchiveJob): Promise<void> {
  if (await archiveWithRetries(threadId, job)) {
    return
  }
  try {
    // A refused or timed-out attempt may still have archived it.
    const archived = await isCodexThreadArchived(threadId, getSystemCodexHomePath(), {
      strictErrors: true
    })
    // After a cancel, whoever resumes the thread or archives it next owns the record.
    if (!archived && !job.cancelled) {
      await forgetArchivedWorkerThread(threadId)
    }
  } catch (error) {
    // Keep the record: a wrong one lists an extra row, a missing one hides the conversation.
    console.warn('[codex] could not check whether a worker thread is archived', threadId, error)
  }
}

/** False when Codex refused every attempt. */
async function archiveWithRetries(threadId: string, job: ArchiveJob): Promise<boolean> {
  for (const delay of ARCHIVE_RETRY_DELAYS_MS) {
    await sleep(delay)
    // One at a time: a startup sweep can release many workers at once.
    const turn = queue.then(async () => {
      if (job.cancelled) {
        return true
      }
      job.running = archiveRecordedThread(threadId)
      return job.running
    })
    queue = turn.then(() => undefined)
    if (await turn) {
      return true
    }
  }
  return false
}

async function archiveRecordedThread(threadId: string): Promise<boolean> {
  try {
    await recordArchivedWorkerThread(threadId)
  } catch (error) {
    // Unrecorded, the archive would drop the conversation from Session History.
    console.warn('[codex] could not record a worker thread to archive', threadId, error)
    return false
  }
  try {
    return await runCodexThreadCommand('archive', threadId, getSystemCodexHomePath())
  } finally {
    noteArchivedWorkerThreadMoved()
  }
}

/** Call before resuming a thread: drops its pending archive and waits out one already running. */
export async function cancelCodexThreadArchive(threadId: string): Promise<void> {
  const id = threadId.toLowerCase()
  const job = jobs.get(id)
  if (job) {
    job.cancelled = true
    await job.running
    // Its retry wait may outlast the follow-up, whose own release must be able to archive again.
    if (jobs.get(id) === job) {
      jobs.delete(id)
    }
  }
}

/** Whether the thread's rollout sits in the archive these homes share. */
export async function isCodexThreadArchived(
  threadId: string,
  codexHome: string,
  options: { strictErrors?: boolean } = {}
): Promise<boolean> {
  for (const home of uniqueHomes([codexHome, getSystemCodexHomePath()])) {
    if (await findCodexArchivedRollout(join(home, 'sessions'), threadId, options)) {
      return true
    }
  }
  return false
}

/**
 * Makes an archived thread resumable from `codexHome` and the user's own home, which archived it. Each
 * home keeps its own index of the rollouts they share, and only an unarchive there clears its mark.
 */
export async function restoreCodexThread(threadId: string, codexHome: string): Promise<boolean> {
  await cancelCodexThreadArchive(threadId)
  const systemHome = getSystemCodexHomePath()
  let restored = await runCodexThreadCommand('unarchive', threadId, systemHome)
  if (uniqueHomes([systemHome, codexHome]).length > 1) {
    // Codex unarchives only an archived rollout, so a live one goes back first.
    const archivedAgain = restored && (await runCodexThreadCommand('archive', threadId, codexHome))
    const restoredHere = await runCodexThreadCommand('unarchive', threadId, codexHome)
    restored =
      restoredHere ||
      (archivedAgain ? await runCodexThreadCommand('unarchive', threadId, systemHome) : restored)
  }
  if (restored) {
    await forgetArchivedWorkerThread(threadId)
  }
  return restored
}

/**
 * For a home that still calls a thread archived after another home restored it. Codex only clears
 * that by unarchiving there, so a home that agrees the thread is live archives it again first.
 */
export async function reindexRestoredCodexThread(
  threadId: string,
  codexHome: string
): Promise<boolean> {
  const homes = [codexHome, getSystemCodexHomePath(), ...(await listOrcaCodexHomes())]
  for (const other of uniqueHomes(homes).slice(1)) {
    if (await runCodexThreadCommand('archive', threadId, other)) {
      return (
        (await runCodexThreadCommand('unarchive', threadId, codexHome)) ||
        (await runCodexThreadCommand('unarchive', threadId, other))
      )
    }
  }
  return false
}

async function listOrcaCodexHomes(): Promise<string[]> {
  const { homes, accounts } = await listHostCodexRolloutHomeSources({})
  const accountHomes = await Promise.all(
    accounts.map(({ accountsRoot, accountId }) =>
      readOwnedHostCodexManagedHome({
        candidatePath: join(accountsRoot, accountId, 'home'),
        managedAccountsRoot: accountsRoot,
        systemCodexHomePath: getSystemCodexHomePath(),
        expectedAccountId: accountId
      })
    )
  )
  return [...homes, ...accountHomes.filter((home) => home !== null)]
}

function uniqueHomes(homes: readonly string[]): string[] {
  const keys = homes.map(normalizeRuntimePathForComparison)
  return homes.filter((_home, index) => keys.indexOf(keys[index]) === index)
}
