import * as z from 'zod'
import { hashKey, type QueryClient } from '@tanstack/react-query'
import { translate } from '../../i18n/mobile-i18n'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { defineHostQuery, type HostQueryRead, type HostSignalEvent } from '../../query/host-query'
import { takeUserOpen, userOpenKey } from '../../query/user-open-intent'
import { hostQueryKey, type HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  gitStatusHostPayloadSchema,
  type MobileGitStatusHostPayload
} from '../git/git-status-reply-schema'
import { gitStatusHostPayloadRead } from '../git/mobile-git-read-operations'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import {
  isMobileGitTransientRefreshError,
  isMobileGitUnavailableReply,
  readMobileGitRefusal
} from './mobile-git-status'
import { SELECTOR_RETRY_COUNT, SELECTOR_RETRY_DELAY_MS } from './mobile-source-control-screen-state'
import { sleep } from '#shared/timers/sleep'

/** The key a tap or a pushed route notes for this workspace's Source Control opening. */
export function gitStatusOpenKey(worktreeId: string): string {
  return userOpenKey('git-status', worktreeId)
}

export type GitStatusRead =
  // `keptRows`: the newest read failed, and the rows are from the last one that worked.
  { kind: 'ready'; status: MobileGitStatusHostPayload; keptRows?: true } | { kind: 'unavailable' }

/** When the shown rows were read; null when a newer read failed and kept older ones. */
export const rowsReadAt = (read: GitStatusRead | undefined, updatedAt: number): number | null =>
  read?.kind === 'ready' && !read.keptRows ? updatedAt : null

// A failed read lists no rows reliably, so the last ones stay; push and merge act on branch and upstream, so those never do.
function keepLastRead(read: GitStatusRead, previous: GitStatusRead | undefined): GitStatusRead {
  if (previous?.kind !== 'ready' || read.kind !== 'ready' || read.status.readError === undefined) {
    return read
  }
  // A confirmed folder is an empty answer, not a failed refresh of the previous checkout.
  if (read.status.folderProject) {
    return read
  }
  // No read has worked yet, so the newest one's partial rows are the best known.
  if (previous.status.readError !== undefined && !previous.keptRows) {
    return read
  }
  const { entries, ignoreCase, didHitLimit } = previous.status
  return {
    kind: 'ready',
    status: { ...read.status, entries, ignoreCase, didHitLimit },
    keptRows: true
  }
}

async function readGitStatus(
  client: RpcClient,
  worktreeId: string,
  revalidating: boolean,
  lineStats = true,
  /** A user act (opening this screen, pull-to-refresh, Retry) may start a stopped WSL distro. */
  wakeWslDistro = false
): Promise<GitStatusRead> {
  for (let attempt = 0; ; attempt += 1) {
    // Changes rows show each file's +/- counts, so ask the host for line stats.
    const reply = await gitStatusHostPayloadRead.request(client, {
      worktree: `id:${worktreeId}`,
      ...(lineStats ? {} : { includeLineStats: false }),
      // Rows are already shown: reuse counts while HEAD and entries match, and never wake a stopped WSL distro.
      ...(revalidating && { reuseLineStats: true, admissionTier: 'background' as const }),
      ...(wakeWslDistro && { wakeWslDistro: true })
    })
    // Inspect refusal code before acceptance policy loses capability/retry routing information.
    const refusal = readMobileGitRefusal(reply)
    if (!refusal) {
      return { kind: 'ready', status: gitStatusHostPayloadRead.interpret(reply) }
    }
    if (isMobileGitUnavailableReply(reply)) {
      return { kind: 'unavailable' }
    }
    const shouldRetry =
      refusal.code === 'selector_not_found' ||
      isMobileGitTransientRefreshError(refusal.code, refusal.message)
    if (!shouldRetry || attempt >= SELECTOR_RETRY_COUNT) {
      throw new Error(
        refusal.message ||
          translate('sourceControl.loaders.loadFailed', 'Unable to load source control')
      )
    }
    await sleep(SELECTOR_RETRY_DELAY_MS)
  }
}

/** Whether a Git event is about this worktree. */
export function gitEventNames(
  event: Extract<HostSignalEvent, { type: 'gitStatusChanged' }>,
  worktreeId: string
): boolean {
  return (
    event.repoId === getRepoIdFromWorktreeId(worktreeId) &&
    (event.worktreeIds?.some((id) => worktreeIdsEqual(id, worktreeId)) ?? true)
  )
}

// The desktop's own repos only: its watcher never sees a relayed server's.
const namesThisStatus = (event: HostSignalEvent, target: HostQueryTarget): boolean =>
  event.type === 'gitStatusChanged' &&
  target.exec === LOCAL_EXECUTION_HOST_ID &&
  gitEventNames(event, target.worktree ?? '')

// Commits, staging and checkouts signal; working-tree edits, SSH and serve don't, so focus and foreground still revalidate once older than 3 s.
export const gitStatusQuery = defineHostQuery({
  family: 'git.status',
  staleTime: 3_000,
  refetchOnWindowFocus: true,
  // A rebase or an agent's commits can signal several times a second.
  signal: { events: ['gitStatusChanged'], floorMs: 1_000, matches: namesThisStatus },
  // Rows from an earlier launch are shown but unconfirmed, so that first read runs at full priority.
  fetch: (
    client,
    target,
    _input: Record<string, never>,
    previous: GitStatusRead | undefined,
    read
  ) =>
    readGitStatus(
      client,
      target.worktree ?? '',
      previous !== undefined && !read.previousFromStore,
      true,
      // The first read after a user open (taken first, so an action's read ends it too), or an action's read.
      takeUserOpen(gitStatusOpenKey(target.worktree ?? '')) || read.live
    ),
  keepCached: keepLastRead,
  persist: {
    version: 1,
    dataSchema: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('ready'),
        status: gitStatusHostPayloadSchema,
        keptRows: z.literal(true).optional()
      }),
      z.object({ kind: z.literal('unavailable') })
    ])
  }
})

const fetchStatusSummary = (
  client: RpcClient,
  target: HostQueryTarget,
  _input: Record<string, never>,
  previous: GitStatusRead | undefined,
  read: HostQueryRead
) =>
  // Lists show many workspaces at once, so only an explicit refresh may start a distro.
  readGitStatus(client, target.worktree ?? '', previous !== undefined, false, read.live)

/** Branch, sync and change count only, for a list that shows no per-file counts; older hosts ignore the opt-out. */
export const gitStatusSummaryQuery = defineHostQuery({
  family: 'git.statusSummary',
  staleTime: 3_000,
  refetchOnWindowFocus: true,
  signal: { events: ['gitStatusChanged'], floorMs: 1_000, matches: namesThisStatus },
  fetch: fetchStatusSummary,
  keepCached: keepLastRead
})

// A relayed server's statuses get no desktop signal (namesThisStatus), so its reads hold no event stream.
export const serverGitStatusSummaryQuery = defineHostQuery({
  family: 'git.statusSummary.server',
  staleTime: 3_000,
  refetchOnWindowFocus: true,
  fetch: fetchStatusSummary,
  keepCached: keepLastRead
})

/** Hands a detailed read to the summary a folder list shows for the same worktree, so Back shows what an action just did. */
export async function publishGitStatusSummary(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget,
  read: GitStatusRead,
  readAt: number,
  /** A read accepted now; otherwise a cached one, which can't tell whether a summary read out started before it. */
  accepted: boolean
): Promise<void> {
  // An earlier launch's copy is unconfirmed; the summary's own read decides.
  if (
    holdsRestoredHostQueryData(
      queryClient,
      hashKey(hostQueryKey(hostId, gitStatusQuery.family, target, {}))
    )
  ) {
    return
  }
  const summary =
    target.exec === LOCAL_EXECUTION_HOST_ID ? gitStatusSummaryQuery : serverGitStatusSummaryQuery
  const queryKey = hostQueryKey(hostId, summary.family, target, {})
  // No list reads this worktree, or its summary, a failed read included, is newer than this read.
  const supersedes = () => {
    const state = queryClient.getQueryState(queryKey)
    return state !== undefined && Math.max(state.dataUpdatedAt, state.errorUpdatedAt) < readAt
  }
  if (!supersedes()) {
    return
  }
  if (queryClient.getQueryState(queryKey)?.fetchStatus !== 'idle') {
    // A cached read leaves a summary read out to answer for itself.
    if (!accepted) {
      return
    }
    // A summary read out started before this answer; landing later, it would undo it.
    await queryClient.cancelQueries({ queryKey, exact: true }, { silent: true })
  }
  if (supersedes()) {
    queryClient.setQueryData(queryKey, read, { updatedAt: readAt })
  }
}
