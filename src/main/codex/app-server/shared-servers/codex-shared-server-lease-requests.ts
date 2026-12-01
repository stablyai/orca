import { CodexAppServerRequestError } from '../codex-app-server-request-error'
import { CodexAppServerTimeoutError } from '../codex-app-server-session'
import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../codex-app-server-connection'
import {
  codexChildThreadIdsInHistory,
  codexOpenedThreadId,
  codexTurnId
} from './codex-shared-server-frames'
import type { CodexSharedLeaseHost } from './codex-shared-lease-host'
import type { CodexSharedServerLease } from './codex-shared-server-lease'

const OPENS_THREAD = new Set(['thread/start', 'thread/resume', 'thread/fork'])
const CARRIES_HISTORY = new Set(['thread/resume', 'thread/read', 'thread/turns/list'])
/** Reads of thread state, held to the server's few at once: every chat reopening at app start
 *  reads its threads, and together they mustn't burst into one Codex process. */
const METADATA_READS = new Set(['thread/read', 'thread/turns/list', 'thread/loaded/list'])

/** Codex sets this on every command a chat's threads run, so its leftovers are found by lease. */
export const CODEX_SHARED_LEASE_ENV = 'ORCA_CODEX_SHARED_LEASE'

type RequestOptions = {
  timeoutMs?: number | null
  onReply?: (result?: unknown) => void
}

/** What a lease's requests need from the lease itself. */
export type CodexLeaseRequestOwner = {
  readonly id: string
  readonly chatEnv: Readonly<Record<string, string>>
  readonly open: boolean
  /** Quit handed its part to the daemon: it reads nothing more. */
  readonly handedOff: boolean
  readonly host: CodexSharedLeaseHost
  /** thread/start, /resume and /fork still awaiting Codex; close waits for them. */
  readonly pendingOpens: Set<Promise<unknown>>
  /** Rejects every caller still waiting when the lease ends, keyed by the exact sent promise. */
  readonly outstanding: Map<Promise<unknown>, (error: Error) => void>
  /** turn/interrupt RPCs awaiting Codex reply or turn/completed after timeout. */
  readonly recovery: { readonly unsettledInterrupts: Set<string> }
  /** Threads this chat holds now. */
  readonly threads: ReadonlySet<string>
  /** Threads a resume of this chat's has reopened; a failed resume never undoes one of these. */
  readonly resumedThreads: Set<string>
  /** `opened`: by the reply to a thread open, which may find the thread's early frames dropped. */
  claim: (threadId: string, opened?: boolean, history?: boolean) => void
  heldByOther: (threadId: string) => boolean
  /** Drops this chat's own claim on a thread it failed to open. */
  unclaim: (threadId: string) => void
  /** Re-checks the server's backlog now that this chat waits on a reply. */
  noteWaiting: () => void
  abandon: (threadId: string) => void
}

function withLeaseTag(
  params: Record<string, unknown> | undefined,
  leaseId: string,
  chatEnv: Readonly<Record<string, string>>
): Record<string, unknown> {
  const policy = Object.fromEntries(
    Object.entries({ ...chatEnv, [CODEX_SHARED_LEASE_ENV]: leaseId }).map(([key, value]) => [
      `shell_environment_policy.set.${key}`,
      value
    ])
  )
  const config =
    typeof params?.config === 'object' && params.config !== null && !Array.isArray(params.config)
      ? params.config
      : {}
  return {
    ...params,
    config: { ...config, ...policy }
  }
}

/** One request of a chat on a shared server: routing claims, turn tracking, and an open whose
 *  answer arrives after its caller gave up still being let go. */
export async function sendCodexLeaseRequest(
  owner: CodexLeaseRequestOwner,
  method: string,
  params: Record<string, unknown> | undefined,
  options: RequestOptions
): Promise<unknown> {
  const { host } = owner
  const opensThread = OPENS_THREAD.has(method)
  const resumed =
    method === 'thread/resume' && typeof params?.threadId === 'string' ? params.threadId : null
  let resumedNewly = false
  if (resumed) {
    // A chat leaving this thread finishes its cleanup first, so it can't stop this one's work.
    await host.threadReleased(resumed)
    if (!owner.open || host.retirement.isRetiring) {
      throw new Error(`codex app-server connection is closed (${method})`)
    }
    // Separate servers refuse a second writer this way; one server would hand the thread over.
    if (owner.heldByOther(resumed)) {
      const detail = `thread ${resumed} already has an active writer`
      throw new CodexAppServerRequestError(
        method,
        -32600,
        `codex app-server ${method} failed: ${detail}`,
        detail
      )
    }
    resumedNewly = !owner.threads.has(resumed)
    owner.claim(resumed)
  }
  if (!owner.open || host.retirement.isRetiring) {
    throw new Error(`codex app-server connection is closed (${method})`)
  }
  const turnThreadId =
    method === 'turn/start' && typeof params?.threadId === 'string' ? params.threadId : null
  const interruptTurnId =
    method === 'turn/interrupt' && typeof params?.turnId === 'string' && params.turnId.length > 0
      ? params.turnId
      : null
  let callerGone = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendCodexLeaseRequest is called exclusively by CodexSharedServerLease.
  const lease = owner as CodexSharedServerLease
  if (interruptTurnId) {
    host.retirement.trackInterrupt(lease, interruptTurnId)
  }
  const via =
    (METADATA_READS.has(method) &&
      host.relay?.metadataReads(() => owner.open && !owner.handedOff, lease)) ||
    host.connection
  const sent = host.retirement.withRequestLease(lease, () =>
    via.request(method, opensThread ? withLeaseTag(params, owner.id, owner.chatEnv) : params, {
      // An open is timed here, not by the transport, so a late answer still reaches onReply.
      timeoutMs: opensThread
        ? null
        : options.timeoutMs === undefined
          ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS
          : options.timeoutMs,
      // Claimed before the reply's continuation, so frames Codex sent first reach this chat first.
      onReply: (result) => {
        const threadId = opensThread ? codexOpenedThreadId(result) : null
        if (threadId) {
          if (owner.open && !callerGone) {
            owner.claim(threadId, true)
            if (method === 'thread/resume') {
              owner.resumedThreads.add(threadId)
            }
          } else {
            owner.abandon(threadId)
          }
        }
        if (CARRIES_HISTORY.has(method) && owner.open && !callerGone) {
          // A helper another chat already holds stays with it, with its liveness and cleanup; one
          // this chat holds already has nothing waiting (a long history names it many times).
          for (const child of new Set(codexChildThreadIdsInHistory(result))) {
            if (owner.open && !owner.threads.has(child) && !owner.heldByOther(child)) {
              owner.claim(child, false, true)
            }
          }
        }
        const turnId = turnThreadId ? codexTurnId(result) : null
        if (turnThreadId && turnId) {
          host.noteTurnStarted(turnThreadId, turnId)
        }
        options.onReply?.(result)
      }
    })
  )
  if (turnThreadId) {
    host.trackTurnStart(turnThreadId, sent)
  }
  if (opensThread) {
    owner.pendingOpens.add(sent)
    const settle = (): void => {
      owner.pendingOpens.delete(sent)
      host.turnsChanged()
      host.router.openSettled()
    }
    sent.then(settle, settle)
  }
  const openTimeoutMs = opensThread
    ? options.timeoutMs === undefined
      ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS
      : options.timeoutMs
    : null
  return await new Promise<unknown>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const giveUp = (error: Error): void => {
      callerGone = true
      clearTimeout(timer)
      owner.outstanding.delete(sent)
      reject(error)
    }
    owner.outstanding.set(sent, giveUp)
    owner.noteWaiting()
    if (openTimeoutMs !== null) {
      timer = setTimeout(
        () =>
          giveUp(
            new CodexAppServerTimeoutError(`codex app-server ${method} exceeded ${openTimeoutMs}ms`)
          ),
        openTimeoutMs
      )
    }
    sent.then(
      (result) => {
        clearTimeout(timer)
        owner.outstanding.delete(sent)
        if (interruptTurnId) {
          host.retirement.clearInterrupt(lease, interruptTurnId)
        }
        // A thread that opened after the chat began closing was let go in onReply, not handed over.
        if (opensThread && !owner.open) {
          reject(new Error(`codex app-server connection is closed (${method})`))
        } else {
          resolve(result)
        }
        host.turnsChanged()
      },
      (error: unknown) => {
        clearTimeout(timer)
        owner.outstanding.delete(sent)
        if (interruptTurnId && !(error instanceof CodexAppServerTimeoutError)) {
          host.retirement.clearInterrupt(lease, interruptTurnId)
        }
        // Codex opened nothing, so another chat may still open this thread here.
        if (resumed && resumedNewly && !owner.resumedThreads.has(resumed)) {
          owner.unclaim(resumed)
        }
        reject(error instanceof Error ? error : new Error(String(error)))
        host.turnsChanged()
      }
    )
  })
}
