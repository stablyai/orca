import { describe, expect, it, vi } from 'vitest'
import { retireOutgrownStructuredAgentSessionChild } from './structured-agent-session-outgrown-child'

type Session = NonNullable<Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]>

function usageLimitedSession(options: { usageLimited?: boolean; accountKey?: string } = {}) {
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
          signedOut: false,
          usageLimited: options.usageLimited ?? true,
          nextMessage: null,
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
    settledChildWork?: boolean
    live?: 'agent' | 'command'
    active?: boolean
    launchAccountKey?: string
    accountSwitch?: boolean
  } = {}
): Promise<boolean> {
  let stopped = false
  let childWorkOpen = Boolean(race.live)
  const childWork =
    race.settledChildWork || race.live
      ? [
          {
            id: 'sub-1',
            kind: race.live ?? ('agent' as const),
            state: 'done' as const,
            membership: race.live ? ('live' as const) : ('settled' as const),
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
    working: false,
    activeTurn: race.active === true,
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
      canReleaseAgents: () => true,
      childWorkOpen: () => childWorkOpen,
      providerHoldsDispatch: () => false
    },
    ...(race.launchAccountKey !== undefined
      ? { launchAccountKey: () => race.launchAccountKey! }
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
      childWorkOpen ||= race.childWorkOpensBeforeStop === true
      stopped = !onlyIf || onlyIf()
    },
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  return stopped
}

describe('retireOutgrownStructuredAgentSessionChild', () => {
  it('releases stalled Claude agents after a refusal while a command or active turn still holds', async () => {
    const { session } = usageLimitedSession()
    expect(await retire(session, { live: 'agent' })).toBe(true)
    expect(await retire(session, { live: 'command' })).toBe(false)
    expect(await retire(session, { live: 'agent', active: true })).toBe(false)
  })

  it('retires a usage-limited agent that stayed idle', async () => {
    const { session } = usageLimitedSession()
    expect(await retire(session)).toBe(true)
  })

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
    const { session } = usageLimitedSession()
    expect(await retire(session, { childWorkOpensBeforeStop: true })).toBe(false)
  })

  it('retires a usage-limited child with a settled subagent on send while keeping accountSwitch wake-ups and healthy children', async () => {
    const limited = usageLimitedSession({ usageLimited: true, accountKey: 'acct-a' })
    expect(await retire(limited.session, { settledChildWork: true })).toBe(true)
    expect(
      await retire(limited.session, {
        settledChildWork: true,
        launchAccountKey: 'acct-b',
        accountSwitch: true
      })
    ).toBe(false)

    const healthy = usageLimitedSession({ usageLimited: false, accountKey: 'acct-a' })
    expect(
      await retire(healthy.session, {
        settledChildWork: true,
        launchAccountKey: 'acct-b'
      })
    ).toBe(false)
    expect(
      await retire(healthy.session, {
        settledChildWork: true,
        launchAccountKey: 'acct-b',
        accountSwitch: true
      })
    ).toBe(false)
  })
})
