import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalCurrentWorkAuthority } from './journal-observer-read'
import { journalSqlFailure, restoreJournalSqlFailure } from './journal-sql-failure'
import { readJournalSqlWorkAnswer, readJournalSqlWorkAnswerOnce } from './journal-sql-work-answer'
import type { JournalSqlWorkRead, JournalSqlWorkResult } from './journal-work-read'
import { AgentSessionJournalError } from './writing/journal-write-guards'

function makeAuthority(): JournalCurrentWorkAuthority {
  return {
    handle: 'handle-1',
    record: null,
    ended: undefined,
    replaced: undefined,
    child: undefined,
    handingOver: [],
    continuingUnadmitted: [],
    finalizing: [],
    openedThrough: { epoch: 'epoch-1', sequence: 0 },
    operationalRevision: 0
  }
}

function makeWorkAnswer(
  cursor: AgentJournalCursor,
  physicalCursor: AgentJournalCursor,
  authority: JournalCurrentWorkAuthority
): JournalSqlWorkResult {
  return {
    cursor,
    physicalCursor,
    authority,
    result: {
      kind: 'state',
      state: {
        liveFence: null,
        allowsObservation: true,
        working: false,
        commandAdmission: {
          promptPending: false,
          owesSend: false,
          handoverOwesSend: false
        },
        owesAnySend: false,
        owedEnteredSubmissions: [],
        owedSendingSubmissions: [],
        activeTurn: null,
        latestTurn: null,
        actionablePrompts: [],
        restatedSubmissions: [],
        viewKey: 'view:false',
        workViewKey: 'work:false'
      }
    }
  }
}

function makeJournal(
  workImpl: (
    request: JournalSqlWorkRead,
    options?: { signal?: AbortSignal }
  ) => Promise<JournalSqlWorkResult>
) {
  let cursor: AgentJournalCursor = { epoch: 'epoch-1', sequence: 1 }
  let physicalCursor: AgentJournalCursor = { epoch: 'epoch-1', sequence: 1 }
  const work = vi.fn(workImpl)
  return {
    journal: {
      isClosed: false,
      identity: {
        sessionId: 'chat-77923',
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      cursor: () => ({ ...cursor }),
      physicalCursor: () => ({ ...physicalCursor }),
      observationHandle: () => 'handle-1',
      openingCursor: () => ({ epoch: 'epoch-1', sequence: 0 }),
      reads: {
        work,
        queue: vi.fn(async () => {
          throw new Error('unexpected queue read')
        })
      }
    },
    work,
    setCursor: (next: AgentJournalCursor) => {
      cursor = next
    },
    setPhysicalCursor: (next: AgentJournalCursor) => {
      physicalCursor = next
    }
  }
}

describe('journal-sql-work-answer bounded mismatch retries (#77923)', () => {
  it('fails after 4 reads on lost commit ack while readJournalSqlWorkAnswerOnce still returns null', async () => {
    const authority = makeAuthority()
    const fixture = makeJournal(async () =>
      makeWorkAnswer(
        { epoch: 'epoch-1', sequence: 2 },
        { epoch: 'epoch-1', sequence: 2 },
        authority
      )
    )

    expect(
      await readJournalSqlWorkAnswerOnce(fixture.journal, () => authority, { kind: 'state' })
    ).toBeNull()
    fixture.work.mockClear()

    let caught: unknown
    try {
      await readJournalSqlWorkAnswer(fixture.journal, () => authority, { kind: 'state' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AgentSessionJournalError)
    if (caught instanceof AgentSessionJournalError) {
      expect(caught.code).toBe('journal_position_diverged')
      const restored = restoreJournalSqlFailure(journalSqlFailure(caught))
      expect(restored).toBeInstanceOf(AgentSessionJournalError)
      if (restored instanceof AgentSessionJournalError) {
        expect(restored.code).toBe('journal_position_diverged')
      }
    }
    expect(fixture.work).toHaveBeenCalledTimes(4)
  })

  it('fails after 4 reads when only physicalCursor disagrees while live handle stays pinned', async () => {
    const authority = makeAuthority()
    const fixture = makeJournal(async () =>
      makeWorkAnswer(
        { epoch: 'epoch-1', sequence: 1 },
        { epoch: 'epoch-1', sequence: 2 },
        authority
      )
    )

    await expect(
      readJournalSqlWorkAnswer(fixture.journal, () => authority, { kind: 'state' })
    ).rejects.toMatchObject({
      name: 'AgentSessionJournalError',
      code: 'journal_position_diverged'
    })
    expect(fixture.work).toHaveBeenCalledTimes(4)
  })

  it('recovers when a transient concurrent write advances the handle before the retry', async () => {
    const authority = makeAuthority()
    let calls = 0
    const fixture = makeJournal(async () => {
      calls += 1
      if (calls === 1) {
        fixture.setCursor({ epoch: 'epoch-1', sequence: 2 })
        fixture.setPhysicalCursor({ epoch: 'epoch-1', sequence: 2 })
      }
      return makeWorkAnswer(
        { epoch: 'epoch-1', sequence: 2 },
        { epoch: 'epoch-1', sequence: 2 },
        authority
      )
    })

    const answer = await readJournalSqlWorkAnswer(fixture.journal, () => authority, {
      kind: 'state'
    })
    expect(answer.kind).toBe('state')
    expect(fixture.work).toHaveBeenCalledTimes(2)
  })

  it('resets the mismatch counter whenever live handle state advances across 8 reads', async () => {
    const authority = makeAuthority()
    let calls = 0
    const fixture = makeJournal(async () => {
      calls += 1
      if (calls < 8) {
        const next = { epoch: 'epoch-1', sequence: calls + 1 }
        fixture.setCursor(next)
        fixture.setPhysicalCursor(next)
        return makeWorkAnswer(next, next, authority)
      }
      const settled = { epoch: 'epoch-1', sequence: 8 }
      return makeWorkAnswer(settled, settled, authority)
    })

    const answer = await readJournalSqlWorkAnswer(fixture.journal, () => authority, {
      kind: 'state'
    })
    expect(answer.kind).toBe('state')
    expect(fixture.work).toHaveBeenCalledTimes(8)
  })

  it('rejects promptly with the custom AbortSignal reason during mismatch backoff', async () => {
    const authority = makeAuthority()
    const controller = new AbortController()
    const customReason = new Error('caller cancelled read')
    let calls = 0
    const fixture = makeJournal(async () => {
      calls += 1
      if (calls === 2) {
        queueMicrotask(() => controller.abort(customReason))
      }
      return makeWorkAnswer(
        { epoch: 'epoch-1', sequence: 2 },
        { epoch: 'epoch-1', sequence: 2 },
        authority
      )
    })

    await expect(
      readJournalSqlWorkAnswer(
        fixture.journal,
        () => authority,
        { kind: 'state' },
        controller.signal
      )
    ).rejects.toBe(customReason)
    expect(fixture.work).toHaveBeenCalledTimes(2)
  })

  it('resets the mismatch budget when live position advances between backoff attempts', async () => {
    const authority = makeAuthority()
    let calls = 0
    let openingCursorCalls = 0
    let dbSequence = 2
    const fixture = makeJournal(async () => {
      calls += 1
      return makeWorkAnswer(
        { epoch: 'epoch-1', sequence: dbSequence },
        { epoch: 'epoch-1', sequence: dbSequence },
        authority
      )
    })
    fixture.journal.openingCursor = () => {
      openingCursorCalls += 1
      if (openingCursorCalls === 6) {
        queueMicrotask(() => {
          fixture.setCursor({ epoch: 'epoch-1', sequence: 2 })
          fixture.setPhysicalCursor({ epoch: 'epoch-1', sequence: 2 })
          dbSequence = 3
        })
      }
      return { epoch: 'epoch-1', sequence: 0 }
    }

    await expect(
      readJournalSqlWorkAnswer(fixture.journal, () => authority, { kind: 'state' })
    ).rejects.toMatchObject({
      name: 'AgentSessionJournalError',
      code: 'journal_position_diverged'
    })
    expect(calls).toBe(7)
  })

  it('resets the mismatch budget when authority changes between backoff attempts', async () => {
    let authority = makeAuthority()
    let calls = 0
    let openingCursorCalls = 0
    const fixture = makeJournal(async () => {
      calls += 1
      return makeWorkAnswer(
        { epoch: 'epoch-1', sequence: 2 },
        { epoch: 'epoch-1', sequence: 2 },
        authority
      )
    })
    fixture.journal.openingCursor = () => {
      openingCursorCalls += 1
      if (openingCursorCalls === 6) {
        queueMicrotask(() => {
          authority = { ...authority, operationalRevision: 1 }
        })
      }
      return { epoch: 'epoch-1', sequence: 0 }
    }

    await expect(
      readJournalSqlWorkAnswer(fixture.journal, () => authority, { kind: 'state' })
    ).rejects.toMatchObject({
      name: 'AgentSessionJournalError',
      code: 'journal_position_diverged'
    })
    expect(calls).toBe(7)
  })
})
