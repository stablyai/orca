import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError
} from '../../../provider-relay/app-provider-relays'
import {
  codexPooledRunOf,
  sameCodexRun,
  CodexKeptWorkActiveError,
  type CodexAccountTarget,
  type CodexPooledRun
} from './codex-shared-server-kept-runs'
import type { CodexSharedServerOpenOptions } from './codex-shared-server-key'
import type { CodexSharedServer } from './codex-shared-server'
import type { CodexKeptServers } from './codex-shared-server-kept-servers'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexLeaseRelease } from './codex-shared-lease-host'
import { keptAccountMatches } from './codex-shared-server-open'

export type KeptChat = { sessionId: string; run: CodexPooledRun; rootThreadIds: readonly string[] }

type CleanupHost = {
  kept: CodexKeptServers
  freeUnleased(server: CodexSharedServer): void
  cancelIdleStop(server: CodexSharedServer): void
}

export async function preparePlacedRun(
  host: CleanupHost,
  sessionId: string,
  target: CodexAccountTarget,
  start: NonNullable<CodexSharedServerOpenOptions['start']>,
  root: string | null
): Promise<boolean> {
  const run = await host.kept.barrier(sessionId, start.passive)
  if (!run) {
    return false
  }
  const current = () => start.current() && sameCodexRun(run, codexPooledRunOf(sessionId))
  const partial = host.kept.partial(sessionId, run)
  if (!current()) {
    throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
  }
  if (start.passive) {
    host.kept.refusePartial(sessionId, run)
    return true
  }
  if (!partial && keptAccountMatches(sessionId, run, host.kept.find(run), target)) {
    return true
  }
  if (start.startedFor === undefined || !root) {
    host.kept.refusePartial(sessionId, run)
    throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
  }
  let live = false
  const noteLive = () => {
    live = true
  }
  const recovered = await cleanKept(host, {
    sessionId,
    run,
    rootThreadIds: start.startedFor !== undefined && root ? [root, ...(partial?.roots ?? [])] : [],
    current,
    quietOnly: partial?.authorized ? undefined : noteLive
  })
  if (recovered && start.current()) {
    const after = await host.kept.barrier(sessionId, false)
    if (start.current() && (!after || sameCodexRun(run, after))) {
      return false
    }
  }
  if (live && !partial && current()) {
    throw new CodexKeptWorkActiveError(sessionId, run)
  }
  host.kept.refusePartial(sessionId, run)
  throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
}

export async function cleanKept(
  host: CleanupHost,
  input: KeptChat & { current?: () => boolean; quietOnly?: (() => void) | undefined }
): Promise<boolean> {
  const moving = input.current !== undefined
  const resolved = await host.kept
    .serverForDelete(input.sessionId, input.run, !moving)
    .catch((error: unknown) => {
      if (moving && error instanceof KeptProviderRelayEndedError) {
        return { kind: 'gone' as const }
      }
      throw error
    })
  if (resolved.kind !== 'server') {
    if (resolved.kind === 'gone') {
      host.kept.discard(input.sessionId, input.run)
    } else if (moving && resolved.kind === 'ended') {
      await host.kept.barrier(input.sessionId, false)
    }
    return resolved.kind !== 'unreachable'
  }
  const { server } = resolved
  try {
    host.cancelIdleStop(server)
    if (!host.kept.matches(server, input.run)) {
      return false
    }
    return await stopUnopenedKeptCodexChat(server, {
      sessionId: input.sessionId,
      workload: input.run.workload,
      rootThreadIds: input.rootThreadIds,
      current: () =>
        input.current?.() !== false && sameCodexRun(input.run, codexPooledRunOf(input.sessionId)),
      quietOnly: input.quietOnly,
      moving
    })
  } finally {
    host.freeUnleased(server)
  }
}

/** In-flight unopened-kept delete teardowns per server so concurrent deletes join one proof. */
const inFlightKeptDeletes = new WeakMap<CodexSharedServer, Map<string, Promise<boolean>>>()

/** Stops an unopened kept chat's threads on a shared server (delete before tab reopen): interrupts
 *  its loaded root + subagent subtree, stops its workload commands, unsubscribes its threads, and
 *  retires its kept-run entry. False when turn-stop proof failed or another lease owns a root. */
type KeptStop = {
  sessionId: string
  workload: string
  rootThreadIds: readonly string[]
  current?: () => boolean
  quietOnly?: (() => void) | undefined
  moving?: boolean
}

export function stopUnopenedKeptCodexChat(
  server: CodexSharedServer,
  input: KeptStop
): Promise<boolean> {
  const key = `${input.sessionId}\0${input.workload}`
  let active = inFlightKeptDeletes.get(server)
  if (!active) {
    active = new Map()
    inFlightKeptDeletes.set(server, active)
  }
  const existing = active.get(key)
  if (existing) {
    return existing
  }
  const run = runUnopenedKeptDelete(server, input).finally(() => {
    if (active.get(key) === run) {
      active.delete(key)
    }
  })
  active.set(key, run)
  return run
}

async function runUnopenedKeptDelete(server: CodexSharedServer, input: KeptStop): Promise<boolean> {
  const roots = [...new Set(input.rootThreadIds.filter(Boolean))]
  await Promise.all(roots.map(server.threadReleased))
  if (input.current?.() === false) {
    return false
  }
  if (server.exited) {
    await server.afterReap()
    if (server.workloadVerdict() !== 'exited' || input.current?.() === false) {
      return false
    }
    server.keep.partEnded(input.sessionId, input.workload)
    return true
  }
  if (server.keep.endedChats.has(input.sessionId)) {
    return true
  }
  if (
    [...server.leases].some((lease) => lease.sessionId === input.sessionId) ||
    roots.some((id) => server.router.isClaimed(id))
  ) {
    return false
  }

  let live = false
  const quietOnly =
    input.quietOnly &&
    (() => {
      live = true
      input.quietOnly?.()
    })
  const current = () => !live && input.current?.() !== false
  const lease = new CodexSharedServerLease(
    server,
    quietOnly ? { onServerRequest: quietOnly } : {},
    input.sessionId,
    {},
    input.workload,
    true
  )
  server.leases.add(lease)
  if (!quietOnly) {
    lease.beginDeleteRelease()
  }
  try {
    for (const threadId of roots) {
      server.router.claim(threadId, lease)
    }
    if (!current()) {
      return false
    }
    const result = await server
      .release(lease, quietOnly, input.current ? current : undefined, input.moving)
      .catch((): CodexLeaseRelease => ({ writerStopped: false, workloadGone: false }))
    return result.writerStopped && result.workloadGone && !server.keep.exitUnobserved
  } finally {
    lease.endQuietly()
    server.router.leave(lease)
    server.leases.delete(lease)
    server.ended()
  }
}
