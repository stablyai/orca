import { closeMemberChat } from './bot-mail-chat'
import type { BotGroup, BotGroupMember } from '../../shared/bots/bot-group'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { BotGroupRuntime } from './bot-group-runtime'
import { requireStructuredHost } from './bot-chat-session'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

type Retirement = {
  state: 'pending' | 'verified' | 'failed'
  promise: Promise<void>
  error?: unknown
  retryable?: boolean
}
const retirements = new WeakMap<BotGroupRuntime, Map<string, Retirement>>()

class RetirementPending extends Error {
  constructor(readonly ready: Promise<void>) {
    super('Group member retirement is still in progress')
  }
}

export async function runRetirementAwareGroupOperation<T>(
  groups: BotGroupRuntime,
  groupId: string,
  operation: () => Promise<T>
): Promise<T> {
  for (;;) {
    try {
      return await runKeyedSerializedOperation(groups.queues, groupId, operation)
    } catch (error) {
      if (!(error instanceof RetirementPending)) {
        throw error
      }
      await error.ready
    }
  }
}

export async function stopRetiringMembers(
  groups: BotGroupRuntime,
  previous: BotGroup,
  leaving: readonly BotGroupMember[]
) {
  const host = await requireStructuredHost(groups.runtime)
  let active = retirements.get(groups)
  if (!active) {
    active = new Map()
    retirements.set(groups, active)
  }
  for (const member of leaving) {
    if (
      member.retiring &&
      !member.retirementFailureTracked &&
      !member.retirementHistoryVerified &&
      !active.has(member.sessionId)
    ) {
      throw new Error('Retiring group member history could not be verified; recovery is required')
    }
  }
  const ids = new Set(leaving.map((member) => member.sessionId))
  const mark = (members: BotGroupMember[]) =>
    members.map((member) =>
      ids.has(member.sessionId)
        ? { ...member, retiring: true as const, retirementFailureTracked: true as const }
        : member
    )
  groups.store.put({
    ...previous,
    members: mark(previous.members),
    ...(previous.threads && {
      threads: previous.threads.map((thread) => ({ ...thread, members: mark(thread.members) }))
    })
  })
  groups.changed(previous.id)
  for (const member of leaving) {
    if (member.retirementHistoryVerified || active.has(member.sessionId)) {
      continue
    }
    const written = host.reads.captureStreamedEventWrites(member.sessionId)
    const retirement: Retirement = {
      state: 'pending',
      promise: Promise.resolve()
    }
    let verifying = false
    retirement.promise = (async () => {
      await host.flushStreamedEvents(member.sessionId)
      const result = await closeStructuredAgentSessionChild(member.sessionId, {
        runtime: groups.runtime,
        skipBotHandover: true
      })
      const stopped = result.stopped || (result.whenStartEnds && (await result.whenStartEnds))
      if (!stopped) {
        throw new Error(result.reason ?? 'Could not stop a retiring group member session')
      }
      verifying = true
      await written()
    })().then(
      () => {
        retirement.state = 'verified'
      },
      (error: unknown) => {
        retirement.state = 'failed'
        retirement.error = error
        retirement.retryable = !verifying
      }
    )
    active.set(member.sessionId, retirement)
  }
  const waiting = leaving.flatMap((member) => {
    const retirement = active.get(member.sessionId)
    return retirement?.state === 'pending' ? [retirement.promise] : []
  })
  if (waiting.length) {
    throw new RetirementPending(Promise.all(waiting).then(() => undefined))
  }
  for (const member of leaving) {
    const retirement = active.get(member.sessionId)
    if (retirement?.state === 'failed') {
      if (retirement.retryable) {
        active.delete(member.sessionId)
      }
      throw retirement.error
    }
  }
  const verified = (members: BotGroupMember[]) =>
    members.map((member) =>
      ids.has(member.sessionId) ? { ...member, retirementHistoryVerified: true as const } : member
    )
  const current = groups.store.get(previous.id)
  groups.store.put({
    ...current,
    members: verified(current.members),
    ...(current.threads && {
      threads: current.threads.map((thread) => ({ ...thread, members: verified(thread.members) }))
    })
  })
  for (const member of leaving) {
    active.delete(member.sessionId)
  }
  return host
}

export async function closeSessions(
  groups: BotGroupRuntime,
  sessions: readonly BotGroupMember[],
  alreadyStopped = false
): Promise<void> {
  // Settled, so one session that will not close never leaves the others open.
  await Promise.allSettled(
    sessions.map((member) =>
      closeMemberChat(groups.runtime, member, {
        preserveAutomations: true,
        alreadyStopped
      })
    )
  )
}
