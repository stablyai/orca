import { beginChildResetUpdate } from '../options/structured-agent-session-launch-reset'
import { retainedStructuredAgentSessionWork } from '../delivery/structured-agent-session-outgrown-retirement'
import {
  usageLimitContinueMessageId,
  usageLimitContinueTag
} from './structured-agent-session-usage-limit-chain'
import { describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { retireOutgrownStructuredAgentSessionChild } from './structured-agent-session-outgrown-child'

type Session = NonNullable<Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]>

const MAIL_NOTICE_SUBMISSION: AgentJournalSubmission = {
  clientMessageId: 'mail-1',
  fence: 1,
  payloadFingerprint: 'fp-mail-1',
  dispatchState: 'pending',
  providerItemId: null,
  reason: null,
  submittedAt: 1000,
  resolvedAt: null,
  options: { model: 'claude-opus-4-6' }
}

function usageLimitedSession(
  options: {
    usageLimited?: boolean
    signedOut?: boolean
    accountKey?: string
    nextMessage?: AgentJournalMessageItem | null
  } = {}
) {
  let sequence = 1
  let physicalEpoch = 'e'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement reads only the child's identity, phase, fence and close, the revision and these journal members.
  const session = {
    child: {
      phase: 'ready',
      fence: 1,
      ...(options.accountKey !== undefined ? { accountKey: options.accountKey } : {})
    },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'e', sequence }),
      physicalCursor: () => ({ epoch: physicalEpoch, sequence }),
      reads: {
        outgrownChild: async () => ({
          signedOut: options.signedOut ?? false,
          limitedTurn: options.usageLimited === false ? undefined : { turnItemId: 'limited' },
          nextMessage: options.nextMessage ?? null,
          newestTurnCompletedAt: undefined
        })
      }
    }
  } as unknown as Session
  return {
    session,
    write: () => (sequence += 1),
    replacePhysicalEpoch: () => (physicalEpoch = 'replaced')
  }
}

async function retire(
  session: Session,
  race: {
    scheduled?: boolean
    daemon?: boolean
    duringWorkRead?: () => void
    childWorkOpensBeforeStop?: boolean
    nonAgentChildWorkOpensBeforeStop?: boolean
    settledChildWork?: boolean
    activeTurn?: boolean
    childWorkOpen?: boolean
    nonAgentChildWorkOpen?: boolean
    providerHoldsDispatch?: boolean
    launchAccountKey?: string
    launchAuthRetired?: boolean
    launchAuthSwitched?: boolean
    accountSwitch?: boolean
    next?: AgentJournalSubmission
    requiresModelTransitionRestart?: (next: AgentJournalSubmission) => boolean
  } = {}
): Promise<boolean> {
  let stopped = false
  let childWorkOpen = race.childWorkOpen === true
  let nonAgentChildWorkOpen = race.nonAgentChildWorkOpen === true
  const childWork = race.settledChildWork
    ? [
        {
          id: 'sub-1',
          kind: 'agent' as const,
          state: 'done' as const,
          membership: 'settled' as const,
          firstObservedAt: 100,
          observedAt: 500,
          settledAt: 500,
          stoppable: false,
          invocation: { invocationId: 'inv-1', generation: 1 }
        }
      ]
    : []
  const workAnswer = {
    kind: 'child-work' as const,
    working: race.activeTurn === true,
    activeTurn: race.activeTurn === true,
    actionablePrompt: false,
    newestTurnCompletedAt: undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies only the switch checks and replaces the journal read below.
  const source = {
    deps: {
      adapter: { usageLimitWork: () => (race.daemon ? 'command' : 'schedule-or-workflow') },
      usageLimitAutoContinue: { isAutomaticAccountSwitchingOn: () => true },
      store: { getRecord: () => ({ provider: 'antigravity' }) }
    },
    sessions: new Map(),
    childWorkOpen: () => false,
    readChildWork: () => []
  } as unknown as Parameters<typeof retainedStructuredAgentSessionWork>[0]
  await retireOutgrownStructuredAgentSessionChild('s1', session, {
    provider: 'antigravity',
    work: {
      ...(race.scheduled || race.daemon
        ? retainedStructuredAgentSessionWork(source, 's1')
        : { childWorkOpen: () => childWorkOpen }),
      currentWork: async () => {
        race.duringWorkRead?.()
        return workAnswer
      },
      childWork: () => childWork,
      ...(race.nonAgentChildWorkOpen !== undefined ||
      race.nonAgentChildWorkOpensBeforeStop !== undefined
        ? { nonAgentChildWorkOpen: () => nonAgentChildWorkOpen }
        : {}),
      providerHoldsDispatch: () => race.providerHoldsDispatch === true
    },
    ...(race.next ? { next: race.next } : {}),
    ...(race.requiresModelTransitionRestart
      ? { requiresModelTransitionRestart: race.requiresModelTransitionRestart }
      : {}),
    ...(race.launchAccountKey !== undefined
      ? { launchAccountKey: () => race.launchAccountKey! }
      : {}),
    ...(race.launchAuthRetired !== undefined
      ? { launchAuthRetired: () => race.launchAuthRetired! }
      : {}),
    ...(race.launchAuthSwitched !== undefined
      ? { launchAuthSwitched: () => race.launchAuthSwitched! }
      : {}),
    ...(race.accountSwitch
      ? {
          accountSwitch: {
            committed: () => true,
            currentWorkOnce: async () => workAnswer
          }
        }
      : {}),
    stopAgent: async (_id, onlyIf) => {
      if (race.childWorkOpensBeforeStop) {
        childWorkOpen = true
      }
      if (race.nonAgentChildWorkOpensBeforeStop) {
        childWorkOpen = true
        nonAgentChildWorkOpen = true
      }
      stopped = !onlyIf || onlyIf()
    },
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  return stopped
}

describe('retireOutgrownStructuredAgentSessionChild', () => {
  it('keeps the agent when the journal moves after its work was read', async () => {
    const { session, write } = usageLimitedSession()
    expect(await retire(session, { duringWorkRead: write })).toBe(false)
  })

  it('keeps the agent when the journal is replaced after its work was read', async () => {
    const { session, replacePhysicalEpoch } = usageLimitedSession()
    expect(await retire(session, { duringWorkRead: replacePhysicalEpoch })).toBe(false)
  })

  it('keeps the agent when its generation changes after its work was read', async () => {
    const { session } = usageLimitedSession()
    expect(
      await retire(session, {
        duringWorkRead: () => {
          session.operationalRevision = 1
        }
      })
    ).toBe(false)
  })

  it('keeps the agent when child work opens just before the stop decides', async () => {
    const healthy = usageLimitedSession({ usageLimited: false, accountKey: 'acct-a' })
    expect(
      await retire(healthy.session, {
        launchAccountKey: 'acct-b',
        childWorkOpensBeforeStop: true
      })
    ).toBe(false)

    // Same-account usage-limit retry still respects child work opening before stop.
    const sameAccountLimited = usageLimitedSession({ usageLimited: true, accountKey: 'acct-a' })
    expect(
      await retire(sameAccountLimited.session, {
        launchAccountKey: 'acct-a',
        childWorkOpensBeforeStop: true
      })
    ).toBe(false)

    // Automatic host continue on a switched spent account still respects a background command opening before stop.
    const switchedLimited = usageLimitedSession({ usageLimited: true, accountKey: 'acct-a' })
    expect(
      await retire(switchedLimited.session, {
        launchAccountKey: 'acct-b',
        next: { ...MAIL_NOTICE_SUBMISSION, origin: 'host' },
        nonAgentChildWorkOpensBeforeStop: true
      })
    ).toBe(false)
  })
})

it('keeps an idle daemon through a peer switch until the next send', async () => {
  const { session } = usageLimitedSession({ accountKey: 'a', usageLimited: false })
  const daemon = { daemon: true, launchAccountKey: 'b' }
  expect(await retire(session, { ...daemon, accountSwitch: true })).toBe(false)
  const next = { ...MAIL_NOTICE_SUBMISSION, origin: 'client' as const }
  expect(await retire(session, { ...daemon, next })).toBe(true)
})

it('keeps the current Antigravity login for its reset continue but replaces a switched login', async () => {
  const next = {
    ...MAIL_NOTICE_SUBMISSION,
    origin: 'host' as const,
    clientMessageId: usageLimitContinueMessageId(
      1000,
      usageLimitContinueTag({ turnItemId: 'limited' }),
      '0123456789abcdef'
    )
  }
  const { session } = usageLimitedSession({ accountKey: 'a' })
  const scheduled = { scheduled: true, launchAccountKey: 'b' }
  expect(await retire(session, { ...scheduled, accountSwitch: true })).toBe(false)
  expect(await retire(session, { ...scheduled, next })).toBe(false)
  const person = { ...MAIL_NOTICE_SUBMISSION, origin: 'client' as const }
  expect(await retire(session, { ...scheduled, next: person, launchAccountKey: 'a' })).toBe(true)
  const healthy = usageLimitedSession({ usageLimited: false, accountKey: 'a' })
  expect(await retire(healthy.session, { ...scheduled, next: person })).toBe(true)
  expect(await retire(session, { next, launchAccountKey: 'a' })).toBe(false)
  expect(await retire(session, { next, launchAccountKey: 'b' })).toBe(true)
  expect(await retire(session, { next, launchAccountKey: 'a', launchAuthSwitched: true })).toBe(
    true
  )
  beginChildResetUpdate(session.child, {}, ['model'], false)
  expect(await retire(session, { next, launchAccountKey: 'a' })).toBe(true)
})
