import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import type { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { launchedUnderOtherAccount, owesWakeUp } from './structured-agent-session-outgrown-child'
import {
  AccountMoveHolds,
  type AccountMoveReader
} from './structured-agent-session-account-move-holds'
import {
  AccountMoveKeepRetries,
  keepStructuredAgentSessionSendForAccountMove,
  personsWork
} from './structured-agent-session-account-move-keep'

export type StructuredAgentSessionAccountTransition = {
  waitsFor: 'turn' | 'prompt' | 'child-work' | 'held-send' | 'dispatch' | 'wake-up' | 'retirement'
}

type RetainedWork = ReturnType<typeof retainedStructuredAgentSessionWork>

async function readTransition(
  child: StructuredAgentSessionHostSession['child'],
  deps: {
    work: RetainedWork
    launchAccountHome: () => Promise<AgentSessionAccountHome | null>
    launchAccountKey: () => string | null
    knownOtherAccount: boolean
    onNoMove: () => void
    waitForRetirement?: boolean
  }
): Promise<StructuredAgentSessionAccountTransition | null> {
  if (!child || child.phase === 'starting' || child.close) {
    return null
  }
  let readable = true
  if (
    !deps.knownOtherAccount &&
    !(await launchedUnderOtherAccount(
      child,
      async () => {
        const home = await deps.launchAccountHome().catch(() => null)
        readable = home !== null
        return home
      },
      deps.launchAccountKey
    ))
  ) {
    if (readable) {
      deps.onNoMove()
    }
    return null
  }
  const current = await deps.work.currentWork()
  if (current?.activeTurn) {
    return { waitsFor: 'turn' }
  }
  if (current?.actionablePrompt) {
    return { waitsFor: 'prompt' }
  }
  if (deps.work.childWorkOpen()) {
    return { waitsFor: 'child-work' }
  }
  if (deps.work.providerHoldsDispatch()) {
    return { waitsFor: 'held-send' }
  }
  if (deps.work.hasOpenDispatch()) {
    return { waitsFor: 'dispatch' }
  }
  if (owesWakeUp(current?.newestTurnCompletedAt, deps.work.childWork())) {
    return { waitsFor: 'wake-up' }
  }
  return deps.waitForRetirement ? { waitsFor: 'retirement' } : null
}

export type StructuredAgentSessionAccountTransitionRead = (
  sessionId: string,
  options?: { reader?: AccountMoveReader; continuingId?: string; waitForRetirement?: boolean }
) => Promise<StructuredAgentSessionAccountTransition | null>

export function createStructuredAgentSessionAccountMove(input: {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  retainedWork: (sessionId: string, continuingId?: string) => RetainedWork
  readStopping: (sessionId: string) => Promise<boolean>
  wake: (sessionId: string) => void
}) {
  const { deps, sessions } = input
  const now = () => deps.now?.() ?? Date.now()
  /** Per open chat, the latest continue let past a hold its own Dispatch keeps; goes with the chat. */
  const passing = new WeakMap<StructuredAgentSessionHostSession, string>()
  const keepRetries = new AccountMoveKeepRetries(input.wake, (sessionId) => sessions.has(sessionId))
  const holds = new AccountMoveHolds({
    wake: input.wake,
    wakes: () => deps.accountMoveWakes,
    dispatchKey: (sessionId) => deps.accountMoveWakes?.dispatchKey?.(sessionId),
    dispatchOpen: (sessionId) => input.retainedWork(sessionId).hasOpenDispatch(),
    now,
    sessions
  })
  const accountTransition: StructuredAgentSessionAccountTransitionRead = async (
    sessionId,
    options
  ) => {
    const session = sessions.get(sessionId)
    const reader = options?.reader ?? 'person'
    const child = session?.child
    if (!child || (!child.accountHome && child.accountKey === undefined)) {
      holds.forget(session, sessionId, reader)
      return null
    }
    const held = holds.reusable(session, sessionId)
    if (held?.fresh && child.accountKey === undefined) {
      holds.adopt(session, sessionId, reader)
      return held.transition
    }
    if (!held && child.accountKey === undefined && holds.staysOnAccount(session)) {
      return null
    }
    const read = holds.begin(sessionId)
    let noMove = false
    try {
      if (await input.readStopping(sessionId)) {
        return null
      }
      const transition = await readTransition(child, {
        work: input.retainedWork(sessionId, options?.continuingId),
        launchAccountHome: async () => {
          const record = deps.store.getRecord(sessionId)
          return record ? ((await deps.launchAccountHome?.(record, 'identity')) ?? null) : null
        },
        launchAccountKey: () => deps.adapter.launchAccountKey?.(sessionId) ?? null,
        onNoMove: () => {
          noMove = true
        },
        knownOtherAccount: !!held && child.accountKey === undefined,
        waitForRetirement: options?.waitForRetirement
      })
      if (holds.end(sessionId, read) && sessions.get(sessionId)?.child === child) {
        if (noMove) {
          holds.staysOnAccountFrom(session)
        }
        holds.observe(session, sessionId, transition, reader)
      }
      return transition
    } finally {
      holds.end(sessionId, read)
    }
  }

  return {
    accountTransition,
    holdBeforeHandover: async (sessionId: string, next: AgentJournalSubmission) => {
      const session = sessions.get(sessionId)
      if (!session?.child || !(await personsWork(session.journal, next))) {
        return false
      }
      const transition = await accountTransition(sessionId, {
        continuingId: next.clientMessageId,
        waitForRetirement: true
      })
      if (
        !transition ||
        (transition.waitsFor === 'dispatch' && passing.get(session) === next.clientMessageId)
      ) {
        keepRetries.settled(sessionId)
        return false
      }
      const kept = await keepStructuredAgentSessionSendForAccountMove(
        sessionId,
        session.journal,
        structuredAgentSessionConversationFence(deps.store, sessionId),
        next,
        deps.logger
      )
      if (kept === 'failed') {
        keepRetries.failed(sessionId)
      } else {
        keepRetries.settled(sessionId)
      }
      return true
    },
    closed: (sessionId: string) => {
      keepRetries.settled(sessionId)
      holds.closed(sessionId)
    },
    accountMoveHeld: (sessionId: string): boolean =>
      holds.heldForPerson(sessions.get(sessionId), sessionId),
    /** Its child work settled: a hold waiting on it is read again. */
    accountMoveEvidence: (sessionId: string) => holds.stale(sessionId, 'work'),
    accountMovePasses: (sessionId: string, clientMessageId: string) => {
      const session = sessions.get(sessionId)
      if (session) {
        passing.set(session, clientMessageId)
      }
    },
    /** `reader` no longer waits on the chat's move (no person card, or no continue due). */
    accountMoveSettled: (sessionId: string, reader: AccountMoveReader = 'person'): null => {
      holds.forget(sessions.get(sessionId), sessionId, reader)
      return null
    },

    dispose: () => {
      holds.dispose()
      keepRetries.dispose()
    }
  }
}
