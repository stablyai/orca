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
          usageLimited: options.usageLimited ?? true,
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
    duringWorkRead?: () => void
    childWorkOpensBeforeStop?: boolean
    nonAgentChildWorkOpensBeforeStop?: boolean
    settledChildWork?: boolean
    activeTurn?: boolean
    childWorkOpen?: boolean
    nonAgentChildWorkOpen?: boolean
    providerHoldsDispatch?: boolean
    launchAccountKey?: string
    accountRepicked?: boolean
    pickedAgainBeforeStop?: boolean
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
  await retireOutgrownStructuredAgentSessionChild('s1', session, {
    work: {
      currentWork: async () => {
        race.duringWorkRead?.()
        return workAnswer
      },
      childWork: () => childWork,
      childWorkOpen: () => childWorkOpen,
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
    ...(race.accountRepicked !== undefined
      ? {
          accountRepick: {
            pending: () => race.accountRepicked!,
            latest: () => race.pickedAgainBeforeStop !== true,
            settle: () => {}
          }
        }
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

  it("replaces a busy agent on the old account only after the chat's own account pick", async () => {
    const busy = { activeTurn: true, launchAccountKey: 'acct-b' }
    const onOldAccount = () => usageLimitedSession({ usageLimited: false, accountKey: 'acct-a' })
    // A selection switch leaves owed work to finish on the old account.
    expect(await retire(onOldAccount().session, busy)).toBe(false)
    // A pick for this chat must not let the next prompt join the old agent.
    expect(await retire(onOldAccount().session, { ...busy, accountRepicked: true })).toBe(true)
    // A pick never cuts work on an agent already on the picked account.
    const onPicked = usageLimitedSession({ usageLimited: false, accountKey: 'acct-b' })
    expect(await retire(onPicked.session, { ...busy, accountRepicked: true })).toBe(false)
    // A kept agent that cannot prove its account gets no prompt after the pick, but keeps its work
    // without one.
    const unproven = () => usageLimitedSession({ usageLimited: false })
    expect(await retire(unproven().session, { ...busy, accountRepicked: true })).toBe(true)
    expect(await retire(unproven().session, busy)).toBe(false)
    // A spent old account picks usage-limit first; the pick still replaces its busy agent.
    const spent = usageLimitedSession({ accountKey: 'acct-a' })
    expect(await retire(spent.session, { ...busy, accountRepicked: true })).toBe(true)
    // A write while retirement reads work must not hand the next prompt to the old agent.
    const moving = onOldAccount()
    expect(
      await retire(moving.session, { ...busy, accountRepicked: true, duringWorkRead: moving.write })
    ).toBe(true)
    // Switching back before the stop decides must not cut the work of the agent picked again.
    expect(
      await retire(onOldAccount().session, {
        ...busy,
        accountRepicked: true,
        pickedAgainBeforeStop: true
      })
    ).toBe(false)
  })
})
