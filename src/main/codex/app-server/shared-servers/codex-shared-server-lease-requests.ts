import type { CodexAppServerRequestOptions } from '../codex-app-server-connection-types'
import { CodexAppServerRequestError } from '../codex-app-server-request-error'
import { CodexAppServerTimeoutError } from '../codex-app-server-session'
import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../codex-app-server-connection'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import {
  codexChildThreadIdsInHistory,
  codexOpenedThreadId,
  codexTurnId
} from './codex-shared-server-frames'
import type { CodexSharedLeaseHost } from './codex-shared-lease-host'
import { coalescibleForcedSkillsListCwd } from './codex-shared-server-skills-list'

const OPENS_THREAD = new Set(['thread/start', 'thread/resume', 'thread/fork'])
const CARRIES_HISTORY = new Set(['thread/resume', 'thread/read', 'thread/turns/list'])
/** Reads of thread state, held to the server's few at once: every chat reopening at app start
 *  reads its threads, and together they mustn't burst into one Codex process. */
const METADATA_READS = new Set(['thread/read', 'thread/turns/list', 'thread/loaded/list'])

/** Codex sets this on every command a chat's threads run, so its leftovers are found by lease. */
export const CODEX_SHARED_LEASE_ENV = 'ORCA_CODEX_SHARED_LEASE'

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
  /** Rejects every caller still waiting when the lease ends. */
  readonly outstanding: Set<(error: Error) => void>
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
  options: CodexAppServerRequestOptions
): Promise<unknown> {
  const { host } = owner
  const opensThread = OPENS_THREAD.has(method)
  const resumed =
    method === 'thread/resume' && typeof params?.threadId === 'string' ? params.threadId : null
  let resumedNewly = false
  if (resumed) {
    // A chat leaving this thread finishes its cleanup first, so it can't stop this one's work.
    await host.threadReleased(resumed)
    if (!owner.open) {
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
  const turnThreadId =
    method === 'turn/start' && typeof params?.threadId === 'string' ? params.threadId : null
  const forcedSkillsCwd =
    host.requestForcedSkillsList && !options.onRequestId
      ? coalescibleForcedSkillsListCwd(method, params)
      : null
  const callerTimed = opensThread || turnThreadId !== null
  const giveUpTimeoutMs =
    callerTimed || forcedSkillsCwd !== null
      ? options.timeoutMs === undefined
        ? DEFAULT_CODEX_REQUEST_TIMEOUT_MS
        : options.timeoutMs
      : null
  let callerGone = false
  const via =
    (METADATA_READS.has(method) &&
      host.relay?.metadataReads(() => owner.open && !owner.handedOff)) ||
    host.connection
  const sent =
    forcedSkillsCwd !== null && host.requestForcedSkillsList
      ? host.requestForcedSkillsList(
          forcedSkillsCwd,
          (remaining) =>
            via.request(method, params, {
              timeoutMs:
                remaining === null ? null : Math.max(remaining, DEFAULT_CODEX_REQUEST_TIMEOUT_MS)
            }),
          { timeoutMs: giveUpTimeoutMs, isActive: () => !callerGone && owner.open }
        )
      : via.request(method, opensThread ? withLeaseTag(params, owner.id, owner.chatEnv) : params, {
          onRequestId: options.onRequestId,
          // Opens stay untimed at the transport; turn/starts keep a 120 s ceiling so heard-but-unanswered
          // starts cannot retain dispatcher waiters or lease closures indefinitely.
          timeoutMs: opensThread
            ? null
            : turnThreadId !== null
              ? typeof options.timeoutMs === 'number' &&
                options.timeoutMs > CODEX_SHARED_SERVER_HUNG_MS
                ? options.timeoutMs
                : CODEX_SHARED_SERVER_HUNG_MS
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
            if (!callerGone) {
              options.onReply?.(result)
            }
          }
        })
  if (callerTimed) {
    host.watchUnanswered(method, turnThreadId, sent)
  }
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
  return await new Promise<unknown>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const giveUp = (error: Error): void => {
      callerGone = true
      clearTimeout(timer)
      owner.outstanding.delete(giveUp)
      reject(error)
    }
    owner.outstanding.add(giveUp)
    owner.noteWaiting()
    if (giveUpTimeoutMs !== null) {
      timer = setTimeout(
        () =>
          giveUp(
            new CodexAppServerTimeoutError(
              `codex app-server ${method} exceeded ${giveUpTimeoutMs}ms`
            )
          ),
        giveUpTimeoutMs
      )
    }
    sent.then(
      (result) => {
        clearTimeout(timer)
        owner.outstanding.delete(giveUp)
        // A thread that opened after the chat began closing was let go in onReply, not handed over.
        if (opensThread && !owner.open) {
          reject(new Error(`codex app-server connection is closed (${method})`))
          return
        }
        if (forcedSkillsCwd !== null && !callerGone) {
          options.onReply?.(result)
        }
        resolve(result)
      },
      (error: unknown) => {
        clearTimeout(timer)
        owner.outstanding.delete(giveUp)
        // Codex opened nothing, so another chat may still open this thread here.
        if (resumed && resumedNewly && !owner.resumedThreads.has(resumed)) {
          owner.unclaim(resumed)
        }
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    )
  })
}
