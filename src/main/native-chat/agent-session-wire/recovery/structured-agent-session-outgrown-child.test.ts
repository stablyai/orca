import { describe, expect, it, vi } from 'vitest'
import { retireOutgrownStructuredAgentSessionChild } from './structured-agent-session-outgrown-child'

type Session = NonNullable<Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]>

function usageLimitedSession() {
  let sequence = 1
  let physicalEpoch = 'e'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement reads only the child's identity, phase, fence and close, the revision and these journal members.
  const session = {
    child: { phase: 'ready', fence: 1 },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'e', sequence }),
      physicalCursor: () => ({ epoch: physicalEpoch, sequence }),
      reads: {
        outgrownChild: async () => ({
          signedOut: false,
          usageLimited: true,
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
  race: { duringWorkRead?: () => void; childWorkOpensBeforeStop?: boolean } = {}
): Promise<boolean> {
  let stopped = false
  let childWorkOpen = false
  await retireOutgrownStructuredAgentSessionChild('s1', session, {
    work: {
      currentWork: async () => {
        race.duringWorkRead?.()
        return {
          kind: 'child-work',
          working: false,
          activeTurn: false,
          actionablePrompt: false,
          newestTurnCompletedAt: undefined
        }
      },
      childWork: () => [],
      childWorkOpen: () => childWorkOpen,
      providerHoldsDispatch: () => false
    },
    stopAgent: async (_id, onlyIf) => {
      childWorkOpen = race.childWorkOpensBeforeStop === true
      stopped = !onlyIf || onlyIf()
    },
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  return stopped
}

describe('retireOutgrownStructuredAgentSessionChild', () => {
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
})
