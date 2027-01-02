// Reconciles the in-chat notice when a permission pick couldn't apply to the running reply and
// waits for the next message.

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionImmediatePermission } from './structured-agent-session-launch-permission'
import {
  hasDurablePermissionNotice,
  removePermissionNotice,
  turnPermissionNoticeId,
  writeGuardedPermissionNotice,
  type ActivePermissionTurn
} from './structured-agent-session-permission-notice-journal'

type PermissionNoticeContext = Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions'>

type PermissionNoticeInput = {
  sessionId: string
  journal: AgentSessionJournal
  fence: number
  mode: AgentChatPermissionChoice
  pickSequence: number
  applyFailed: boolean
}

type ActivePermissionNotice = {
  turnItemId: string
  clientMessageId: string
  mode: AgentChatPermissionChoice
}

const activeNotices = new WeakMap<AgentSessionJournal, ActivePermissionNotice>()
const noticeWrites = new WeakMap<AgentSessionJournal, Promise<void>>()
const pickSequences = new WeakMap<AgentSessionJournal, number>()
const activeReadAborts = new WeakMap<AgentSessionJournal, AbortController>()
const reopenChecked = new WeakSet<AgentSessionJournal>()

/** Monotonic per-journal sequence so an older pick never overwrites a newer one, and superseded reads abort immediately. */
export function claimStructuredAgentSessionPermissionPick(journal: AgentSessionJournal): number {
  const next = (pickSequences.get(journal) ?? 0) + 1
  pickSequences.set(journal, next)
  activeReadAborts.get(journal)?.abort()
  activeReadAborts.delete(journal)
  return next
}

export function syncStructuredAgentSessionPermissionNotice(
  context: PermissionNoticeContext,
  input: PermissionNoticeInput & { logger: StructuredAgentSessionLogger }
): Promise<void> {
  const { journal } = input
  if (pickSequences.get(journal) !== input.pickSequence) {
    return Promise.resolve()
  }
  const previousWrite = noticeWrites.get(journal) ?? Promise.resolve()
  const write = previousWrite
    .then(() => reconcilePermissionNotice(context, input))
    .catch((error: unknown) => {
      input.logger.warn('recording deferred permission notice failed', {
        scope: 'live-permission',
        sessionId: input.sessionId,
        error
      })
    })
  const settled = write.then(() => {
    if (noticeWrites.get(journal) === settled) {
      noticeWrites.delete(journal)
    }
  })
  noticeWrites.set(journal, settled)
  return write
}

function isDeferred(
  context: PermissionNoticeContext,
  input: PermissionNoticeInput,
  child: StructuredAgentSessionProviderChild
): boolean {
  const { adapter } = context.deps
  if (adapter.permissionModeRefusedByPolicy?.(input.sessionId, input.mode) === true) {
    return false
  }
  if (adapter.permissionModeRequiresAcquisition?.(input.sessionId, input.mode) === true) {
    return true
  }
  const running = adapter.runningPermissionMode?.(input.sessionId) ?? child.permissionMode
  const effective = adapter.effectivePermissionMode?.(input.sessionId, input.mode) ?? input.mode
  return running !== undefined ? running !== effective : input.applyFailed
}

function liveTarget(context: PermissionNoticeContext, input: PermissionNoticeInput) {
  const session = context.sessions.get(input.sessionId)
  const child = session?.child
  if (
    !session ||
    session.journal !== input.journal ||
    pickSequences.get(input.journal) !== input.pickSequence ||
    !child ||
    child.phase !== 'ready' ||
    child.close ||
    child.fence !== input.fence
  ) {
    return null
  }
  const record = context.deps.store.getRecord(input.sessionId)
  const latestMode = record ? structuredAgentSessionImmediatePermission(context.deps, record) : null
  return record && latestMode === input.mode ? { child, provider: record.provider } : null
}

async function readActiveTurn(
  context: PermissionNoticeContext,
  input: PermissionNoticeInput
): Promise<ActivePermissionTurn | null | 'aborted'> {
  const abort = new AbortController()
  activeReadAborts.set(input.journal, abort)
  try {
    const work = await readHostStructuredAgentSessionWork(
      { store: context.deps.store, sessions: context.sessions },
      input.sessionId,
      { kind: 'turn' },
      abort.signal
    )
    return work.activeTurn
  } catch (error: unknown) {
    if (abort.signal.aborted || pickSequences.get(input.journal) !== input.pickSequence) {
      return 'aborted'
    }
    throw error
  } finally {
    if (activeReadAborts.get(input.journal) === abort) {
      activeReadAborts.delete(input.journal)
    }
  }
}

async function reconcilePermissionNotice(
  context: PermissionNoticeContext,
  input: PermissionNoticeInput
): Promise<void> {
  const { journal, fence, mode } = input
  const initial = liveTarget(context, input)
  if (!initial) {
    return
  }
  const previous = activeNotices.get(journal)
  if (!isDeferred(context, input, initial.child) && !previous && reopenChecked.has(journal)) {
    return
  }
  const activeTurn = await readActiveTurn(context, input)
  if (activeTurn === 'aborted' || activeTurn === null) {
    return
  }
  const live = liveTarget(context, input)
  if (!live) {
    return
  }
  const deferred = isDeferred(context, input, live.child)

  const turnItemId = activeTurn.item.itemId
  const id = turnPermissionNoticeId(turnItemId)
  const matchesTurn = previous?.turnItemId === turnItemId
  if (!deferred) {
    if (matchesTurn || (await hasDurablePermissionNotice(journal, id))) {
      const turnBody = readAgentJournalTurn((await journal.reads.itemBody(turnItemId)) ?? undefined)
      const current = liveTarget(context, input)
      if (turnBody?.state !== 'running' || !current || isDeferred(context, input, current.child)) {
        return
      }
      await removePermissionNotice(journal, id, fence)
      if (matchesTurn) {
        activeNotices.delete(journal)
      }
    }
    reopenChecked.add(journal)
    return
  }
  if (matchesTurn && previous.mode === mode) {
    reopenChecked.add(journal)
    return
  }
  const committed = await writeGuardedPermissionNotice({
    journal,
    fence,
    mode,
    provider: live.provider,
    clientMessageId: id,
    activeTurn,
    stillValid: () => {
      const current = liveTarget(context, input)
      return current !== null && isDeferred(context, input, current.child)
    }
  })
  if (committed) {
    activeNotices.set(journal, { turnItemId, clientMessageId: id, mode })
    reopenChecked.add(journal)
  }
}
