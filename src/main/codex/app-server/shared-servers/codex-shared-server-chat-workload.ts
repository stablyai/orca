import {
  forEachWithConcurrency,
  mapSettledWithConcurrency
} from '#shared/concurrency/map-with-concurrency'
import { scanCodexLeaseProcesses } from './codex-shared-lease-process-scan'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { isCodexAppServerUnsupportedError } from '../codex-app-server-session'
import {
  listCodexThreadBackgroundTerminals,
  terminateCodexBackgroundTerminals
} from '../../structured/background-work/codex-background-terminals'
import { CODEX_SHARED_LEASE_ENV } from './codex-shared-server-lease-requests'
import type { CodexThreadClosings } from '../codex-thread-closings'

/** Requests one close keeps in flight on the shared pipe. */
const CLOSE_RPC_CONCURRENCY = 8

export type CodexMoveCommands = { windows: boolean; unproven: boolean }

export async function codexMoveTerminalsEmpty(
  rpc: Pick<CodexAppServerConnection, 'request'>,
  threads: readonly string[],
  timeoutMs: number | undefined
): Promise<boolean> {
  const checks = await mapSettledWithConcurrency(threads, CLOSE_RPC_CONCURRENCY, (threadId) =>
    listCodexThreadBackgroundTerminals(rpc, threadId, timeoutMs, true)
  )
  return checks.every((check) => check.status === 'fulfilled' && check.value?.length === 0)
}

export type CodexSharedServerProcessSweep = (
  serverPid: number,
  leaseId: string,
  watcherPid?: number
) => Promise<boolean>

/** A dedicated server's close reaped the chat's whole tree; on a shared one only this lease's
 *  commands are stopped. Resolves true only on positive evidence that none is left. */
export async function stopCodexSharedChatWorkload(input: {
  rpc: Pick<CodexAppServerConnection, 'request'>
  threads: readonly string[]
  moveCommands?: CodexMoveCommands
  leaseId: string
  serverPid: number | undefined
  watcherPid?: number
  timeoutMs: number
  quietOnly?: () => void
  /** Stops and checks this lease's processes under the server; true only when none is left. */
  sweep?: CodexSharedServerProcessSweep
}): Promise<boolean> {
  const terminalsGone = await stopListedTerminals(input)
  if (input.serverPid === undefined) {
    return false
  }
  // Codex's own list misses a command that detached from it, and older Codex can't list at all.
  const gone = input.sweep
    ? await input.sweep(input.serverPid, input.leaseId, input.watcherPid)
    : await codexLeaseProcessesGone(
        input.serverPid,
        input.leaseId,
        input.watcherPid,
        process.platform,
        input.quietOnly
      )
  if (input.quietOnly && terminalsGone !== true) {
    return false
  }
  // macOS and Windows have no process proof, so there only a confirmed terminal stop counts.
  return (
    (attributesProcesses(process.platform) ? terminalsGone !== false : terminalsGone === true) &&
    gone
  )
}

/** Only Linux can tie a process to a chat (by its environment). */
function attributesProcesses(platform: NodeJS.Platform): boolean {
  return platform !== 'darwin' && platform !== 'win32'
}

/** Lets the server drop these threads; true when Codex confirmed each (or can't unsubscribe). */
export async function unsubscribeCodexThreads(
  rpc: Pick<CodexAppServerConnection, 'request'>,
  threads: readonly string[],
  timeoutMs: number,
  closings?: CodexThreadClosings,
  confirmUnload = false
): Promise<boolean> {
  const results = await mapSettledWithConcurrency(threads, CLOSE_RPC_CONCURRENCY, (threadId) => {
    const request = () => rpc.request('thread/unsubscribe', { threadId }, { timeoutMs })
    return closings ? closings.unsubscribe(threadId, request, confirmUnload) : request()
  })
  return results.every(
    (result) =>
      result.status === 'fulfilled' ||
      (!confirmUnload && isCodexAppServerUnsupportedError(result.reason))
  )
}

/** true: listed and confirmed gone; false: one survived or Codex failed; null: Codex can't list
 *  (older versions only clean), so the process sweep alone decides. */
async function stopListedTerminals(input: {
  rpc: Pick<CodexAppServerConnection, 'request'>
  threads: readonly string[]
  timeoutMs: number
  quietOnly?: () => void
  moveCommands?: CodexMoveCommands
}): Promise<boolean | null> {
  try {
    // A thread whose listing failed doesn't stop the others' known terminals from being stopped.
    const settled = await mapSettledWithConcurrency(
      input.threads,
      CLOSE_RPC_CONCURRENCY,
      (threadId) =>
        listCodexThreadBackgroundTerminals(
          input.rpc,
          threadId,
          input.timeoutMs,
          !!input.moveCommands
        )
    )
    const unchecked = settled.some((result) => result.status === 'rejected')
    const listed = settled.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : []
    )
    if (
      input.moveCommands &&
      (unchecked ||
        listed.some((list) => !list || (input.moveCommands?.windows && list.length > 0)))
    ) {
      input.moveCommands.unproven = true
    }
    if (listed.some((terminals) => terminals === null)) {
      if (input.quietOnly) {
        return null
      }
      await forEachWithConcurrency(input.threads, CLOSE_RPC_CONCURRENCY, async (threadId) => {
        await input.rpc
          .request('thread/backgroundTerminals/clean', { threadId }, { timeoutMs: input.timeoutMs })
          .catch((error: unknown) => {
            if (!isCodexAppServerUnsupportedError(error)) {
              throw error
            }
          })
      })
      return null
    }
    const terminals = listed.flatMap((terminals) => terminals ?? [])
    if (terminals.length === 0) {
      return !unchecked
    }
    if (input.quietOnly) {
      input.quietOnly()
      return false
    }
    const result = await terminateCodexBackgroundTerminals(input.rpc, terminals, {
      timeoutMs: input.timeoutMs,
      isCurrent: () => true
    })
    if (input.moveCommands && !input.moveCommands.unproven) {
      input.moveCommands.unproven = !(await codexMoveTerminalsEmpty(
        input.rpc,
        input.threads,
        input.timeoutMs
      ))
    }
    return !result.survived && !unchecked
  } catch {
    return false
  }
}

/** Proves none of this lease's processes is left; signals nothing, since a pid that isn't ours to
 *  reap can be reused before any signal lands. On Linux any tagged survivor, or an own process
 *  whose environment couldn't be read, leaves it unproven (the server then drains and its exit
 *  reaps the tree). macOS and Windows can't attribute a process to a chat, so there, as Codex's
 *  own clients do, the interrupted turns and the confirmed stop of the listed terminals are the
 *  proof; on Windows the server's job ends most of what a finished command left running. */
export async function codexLeaseProcessesGone(
  serverPid: number,
  leaseId: string,
  watcherPid?: number,
  platform: NodeJS.Platform = process.platform,
  onLive?: () => void
): Promise<boolean> {
  if (!attributesProcesses(platform)) {
    return true
  }
  try {
    const scan = await scanCodexLeaseProcesses(
      CODEX_SHARED_LEASE_ENV,
      serverPid,
      platform,
      watcherPid
    )
    const live = (scan?.tagged(leaseId).length ?? 0) > 0
    if (live) {
      onLive?.()
    }
    return !!scan?.bounded && scan.unreadable.length === 0 && !live
  } catch {
    return false
  }
}
