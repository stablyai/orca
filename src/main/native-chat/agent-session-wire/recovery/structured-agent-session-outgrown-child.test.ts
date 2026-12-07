import { describe, expect, it, vi } from 'vitest'
import { retireOutgrownStructuredAgentSessionChild } from './structured-agent-session-outgrown-child'

type Session = NonNullable<Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]>

function usageLimitedSession(): { session: Session; write: () => void } {
  let sequence = 1
  const session = {
    child: { phase: 'ready', fence: 1 },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'e', sequence }),
      physicalCursor: () => ({ epoch: 'e', sequence }),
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
  return { session, write: () => (sequence += 1) }
}

async function retire(session: Session, duringWorkRead: () => void): Promise<boolean> {
  let stopped = false
  await retireOutgrownStructuredAgentSessionChild('s1', session, {
    work: {
      currentWork: async () => {
        duringWorkRead()
        return { activeTurn: false, actionablePrompt: false } as never
      },
      childWork: () => [],
      childWorkOpen: () => false,
      providerHoldsDispatch: () => false
    },
    stopAgent: async (_id, onlyIf) => {
      stopped = !onlyIf || onlyIf()
    },
    logger: { warn: vi.fn() } as never
  })
  return stopped
}

describe('retireOutgrownStructuredAgentSessionChild', () => {
  it('retires a usage-limited agent that stayed idle', async () => {
    const { session } = usageLimitedSession()
    expect(await retire(session, () => {})).toBe(true)
  })

  it('keeps the agent when the journal moves after its work was read', async () => {
    const { session, write } = usageLimitedSession()
    expect(await retire(session, write)).toBe(false)
  })

  it('keeps the agent when its generation changes after its work was read', async () => {
    const { session } = usageLimitedSession()
    expect(
      await retire(session, () => {
        session.operationalRevision = 1
      })
    ).toBe(false)
  })
})
