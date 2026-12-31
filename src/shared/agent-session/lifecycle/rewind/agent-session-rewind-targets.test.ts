// Guards #89286: pre-start withdrawn prompts require host capability on both portable and native
// agents, preserve savedRewindKeys().omitted for forks, and fail closed for unsafe portable cuts.
import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../failures/agent-session-failure'
import { agentSessionFailureWords } from '../../failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import { savedRewindKeys } from './agent-session-rewind'
import { createAgentSessionRewindHook } from './agent-session-rewind-request'
import { agentSessionRewindTargetIds } from './agent-session-rewind-targets'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../view/live-read/structured-agent-session-reducer'

const codexKey = (turnId: string) =>
  agentJournalItemKey({ provider: 'codex', threadId: 'thread-1', turnId, ordinal: 0 })
const targets = (
  items: readonly AgentJournalRenderItem[],
  submissions: AgentJournalSubmission[],
  floor = 0,
  portable = true,
  allow = true
) => [...agentSessionRewindTargetIds({ items, submissions }, floor, portable, allow)]

function userItem(itemId: string, sequence: number, text = 'prompt'): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    sequenceIndex: 0,
    observedAt: sequence * 1_000,
    turnScope: { kind: 'thread' },
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }
}

function stopNote(itemId: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    sequenceIndex: 0,
    observedAt: sequence * 1_000,
    turnScope: { kind: 'thread' },
    body: { kind: 'status', tone: 'neutral', text: 'Cancellation requested.' }
  }
}

function withdrawnSubmission(
  clientMessageId: string,
  sequence: number,
  overrides: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: `fp-${clientMessageId}`,
    dispatchState: 'rejected',
    providerItemId: null,
    ...agentSessionFailureWords(agentSessionFailureFact('cancelled', { neverReachedAgent: true }), {
      surface: 'rejection'
    }),
    submittedAt: sequence * 1_000,
    acceptedSequence: sequence,
    submittedSequence: sequence,
    resolvedAt: sequence * 1_000 + 50,
    origin: 'client',
    source: { kind: 'user' },
    ...overrides
  }
}

function acceptedSubmission(
  clientMessageId: string,
  providerItemId: string,
  sequence: number
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: `fp-${clientMessageId}`,
    dispatchState: 'accepted',
    providerItemId,
    reason: null,
    submittedAt: sequence * 1_000,
    acceptedSequence: sequence,
    submittedSequence: sequence,
    resolvedAt: sequence * 1_000 + 100,
    origin: 'client',
    source: { kind: 'user' }
  }
}

function acceptedTurn(
  turnId: string,
  userItemId: string,
  sequence: number
): AgentJournalRenderItem {
  return {
    itemId: `turn-row-${turnId}`,
    revision: 1,
    sequence,
    sequenceIndex: 0,
    observedAt: sequence * 1_000,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'turn',
      turnId,
      userItemId,
      state: 'completed',
      outcome: 'success',
      completedAt: sequence * 1_000 + 500
    }
  }
}

describe('agentSessionRewindTargetIds pre-start withdrawn prompts', () => {
  it('gates pre-start withdrawn prompts on both portable and native hosts while preserving ordinary targets and omitted keys', () => {
    const acceptedKey = codexKey('turn-1')
    const acceptedId = agentJournalSubmissionKey('accepted-1')
    const stopped1 = agentJournalSubmissionKey('stopped-1')
    const stopped2 = agentJournalSubmissionKey('stopped-2')
    const items = [
      userItem(acceptedId, 1),
      acceptedTurn('turn-1', acceptedKey, 2),
      userItem(stopped1, 3),
      stopNote(agentJournalSubmissionKey('stop:1'), 4),
      userItem(stopped2, 5)
    ]
    const submissions: AgentJournalSubmission[] = [
      acceptedSubmission('accepted-1', acceptedKey, 1),
      withdrawnSubmission('stopped-1', 3),
      withdrawnSubmission('stopped-2', 5)
    ]

    // Older hosts without the capability never see withdrawn targets on portable OR native agents.
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, true, false)]).toEqual([
      acceptedId
    ])
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, false, false)]).toEqual([
      acceptedId
    ])
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, true)]).toEqual([acceptedId])
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, false)]).toEqual([acceptedId])

    // Capable hosts offer both withdrawn prompts on portable and native agents.
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, true, true)]).toEqual([
      acceptedId,
      stopped1,
      stopped2
    ])
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, false, true)]).toEqual([
      acceptedId,
      stopped1,
      stopped2
    ])
    // JournalForkPreparation depends on omitted containing rejected submissions.
    const keys = savedRewindKeys(submissions)
    expect(keys.omitted.has(stopped1)).toBe(true)
    expect(keys.omitted.has(stopped2)).toBe(true)
    expect(keys.omitted.has(acceptedId)).toBe(false)
  })

  it('excludes queued, kept-card, answeredInTurn, and providerItemId rejections (including empty string) while keeping a valid control', () => {
    const validId = agentJournalSubmissionKey('valid-stop')
    const queuedCardId = agentJournalSubmissionKey('queued-card')
    const keptCardId = agentJournalSubmissionKey('kept-card')
    const answeredId = agentJournalSubmissionKey('answered-stop')
    const providerKeyedId = agentJournalSubmissionKey('provider-keyed')
    const emptyProviderId = agentJournalSubmissionKey('empty-provider')
    const items = [
      userItem(queuedCardId, 1),
      userItem(keptCardId, 2),
      userItem(answeredId, 3),
      userItem(providerKeyedId, 4),
      userItem(emptyProviderId, 5),
      userItem(validId, 6)
    ]
    const submissions = [
      withdrawnSubmission('queued-card', 1, { queuedMessageId: 'card-1' }),
      withdrawnSubmission('kept-card', 2, { keptAsQueuedMessageId: 'card-2' }),
      withdrawnSubmission('answered-stop', 3, {
        answeredInTurn: { via: 'start', turnItemId: 'turn-1' }
      }),
      withdrawnSubmission('provider-keyed', 4, { providerItemId: codexKey('turn-9') }),
      withdrawnSubmission('empty-provider', 5, { providerItemId: '' }),
      withdrawnSubmission('valid-stop', 6)
    ]

    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, true, true)]).toEqual([
      validId
    ])
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, false, true)]).toEqual([
      validId
    ])
  })

  it('hides native withdrawn target only after a later send or provider item arrives, and blocks portable B after A and C', () => {
    const stoppedA = agentJournalSubmissionKey('stop-a')
    const stoppedB = agentJournalSubmissionKey('stop-b')
    const baseItems = [
      userItem(stoppedA, 1),
      stopNote(agentJournalSubmissionKey('stop:1'), 2),
      userItem(stoppedB, 3)
    ]
    const baseSubs = [withdrawnSubmission('stop-a', 1), withdrawnSubmission('stop-b', 3)]

    // Before any later send: both A and B are eligible on native and portable.
    expect([
      ...agentSessionRewindTargetIds({ items: baseItems, submissions: baseSubs }, 0, false, true)
    ]).toEqual([stoppedA, stoppedB])
    expect([
      ...agentSessionRewindTargetIds({ items: baseItems, submissions: baseSubs }, 0, true, true)
    ]).toEqual([stoppedA, stoppedB])

    // Adding a later pending send with no row blocks native (fail closed), keeps portable A, hides portable B.
    const missingPending: AgentJournalSubmission = {
      clientMessageId: 'later-pending',
      fence: 1,
      payloadFingerprint: 'fp-pending',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 2_000,
      acceptedSequence: 2,
      resolvedAt: null,
      origin: 'client',
      source: { kind: 'user' }
    }
    expect([
      ...agentSessionRewindTargetIds(
        { items: baseItems, submissions: [...baseSubs, missingPending] },
        0,
        false,
        true
      )
    ]).toEqual([])
    expect([
      ...agentSessionRewindTargetIds(
        { items: baseItems, submissions: [...baseSubs, missingPending] },
        0,
        true,
        true
      )
    ]).toEqual([stoppedA])

    // Adding a later accepted send C blocks native A/B and fails closed on portable B (keeps portable A & C).
    const laterKey = codexKey('turn-2')
    const laterOrcaId = agentJournalSubmissionKey('later-send')
    const itemsWithC = [...baseItems, userItem(laterOrcaId, 4), acceptedTurn('turn-2', laterKey, 5)]
    const subsWithC: AgentJournalSubmission[] = [
      ...baseSubs,
      acceptedSubmission('later-send', laterKey, 4)
    ]
    expect([
      ...agentSessionRewindTargetIds({ items: itemsWithC, submissions: subsWithC }, 0, false, true)
    ]).toEqual([laterOrcaId])
    expect([
      ...agentSessionRewindTargetIds({ items: itemsWithC, submissions: subsWithC }, 0, true, true)
    ]).toEqual([stoppedA, laterOrcaId])
  })

  it('excludes orphan orca user items without submissions on native while keeping warm stops after a completed turn', () => {
    const turnKey = codexKey('turn-1')
    const orphanId = agentJournalSubmissionKey('orphan')
    const stoppedId = agentJournalSubmissionKey('warm-stop')
    const items: AgentJournalRenderItem[] = [
      { ...userItem(turnKey, 1), turnScope: { kind: 'turn', turnItemId: 'turn-row-turn-1' } },
      acceptedTurn('turn-1', turnKey, 2),
      userItem(orphanId, 3),
      userItem(stoppedId, 4),
      stopNote(agentJournalSubmissionKey('stop:warm'), 5)
    ]
    const submissions = [withdrawnSubmission('warm-stop', 4)]

    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, false, true)]).toEqual([
      turnKey,
      stoppedId
    ])
  })

  it('disambiguates equal (sequence, sequenceIndex) ties conservatively on portable rewind after a later turn', () => {
    const stoppedA = agentJournalSubmissionKey('tie-a')
    const stoppedB = agentJournalSubmissionKey('tie-b')
    const laterKey = codexKey('turn-2')
    const laterId = agentJournalSubmissionKey('later-c')
    const items = [
      userItem(stoppedA, 1),
      userItem(stoppedB, 1),
      userItem(laterId, 2),
      acceptedTurn('turn-2', laterKey, 3)
    ]
    const submissions: AgentJournalSubmission[] = [
      withdrawnSubmission('tie-a', 1),
      withdrawnSubmission('tie-b', 1),
      acceptedSubmission('later-c', laterKey, 2)
    ]
    expect([...agentSessionRewindTargetIds({ items, submissions }, 0, true, true)]).toEqual([
      stoppedA,
      laterId
    ])
  })

  it('refuses confirm-time capability revocation and old-host sends via shared rewind controller for portable and native chats', async () => {
    const createRunner = () => {
      const refs: { current: unknown }[] = []
      const states: unknown[] = []
      const memos: { deps: readonly unknown[] | undefined; value: unknown }[] = []
      const cbs: { deps: readonly unknown[] | undefined; fn: unknown }[] = []
      const effects: { deps: readonly unknown[] | undefined; cleanup?: () => void }[] = []
      let ri = 0
      let si = 0
      let mi = 0
      let ci = 0
      let ei = 0
      const sameDeps = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
        a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i])
      const hooks = {
        useRef: (init: unknown) => (refs[ri++] ??= { current: init }),
        useState: (init: unknown): [unknown, (next: unknown) => void] => {
          const i = si++
          if (!(i in states)) {
            states[i] = typeof init === 'function' ? init() : init
          }
          return [
            states[i],
            (next: unknown) => {
              states[i] = typeof next === 'function' ? next(states[i]) : next
            }
          ]
        },
        useMemo: (fn: () => unknown, deps?: readonly unknown[]) => {
          const i = mi++
          if (!memos[i] || !sameDeps(memos[i].deps, deps)) {
            memos[i] = { deps, value: fn() }
          }
          return memos[i].value
        },
        useCallback: (fn: unknown, deps?: readonly unknown[]) => {
          const i = ci++
          if (!cbs[i] || !sameDeps(cbs[i].deps, deps)) {
            cbs[i] = { deps, fn }
          }
          return cbs[i].fn
        },
        useLayoutEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
          const i = ei++
          if (!effects[i] || !sameDeps(effects[i].deps, deps)) {
            effects[i]?.cleanup?.()
            const cleanup = fn()
            effects[i] = { deps, ...(typeof cleanup === 'function' ? { cleanup } : {}) }
          }
        },
        useEffect: () => {}
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal synchronous hook harness for non-UI controller test.
      const hookBag = hooks as unknown as Parameters<typeof createAgentSessionRewindHook>[0]
      const evaluate = createAgentSessionRewindHook(hookBag, (n) => n)
      return (input: Parameters<typeof evaluate>[0]) => {
        ri = si = mi = ci = ei = 0
        return evaluate(input)
      }
    }

    for (const portable of [true, false]) {
      const acceptedKey = agentJournalItemKey({
        provider: 'codex',
        threadId: 'thread-1',
        turnId: 'turn-1',
        ordinal: 0
      })
      const acceptedId = agentJournalSubmissionKey('accepted-ctrl')
      const stoppedId = agentJournalSubmissionKey('stopped-ctrl')
      const state = {
        ...EMPTY_STRUCTURED_AGENT_SESSION,
        epoch: 'e1',
        fence: 1,
        status: 'ready' as const,
        items: [
          userItem(acceptedId, 1),
          acceptedTurn('turn-1', acceptedKey, 2),
          userItem(stoppedId, 3)
        ],
        submissions: [
          acceptedSubmission('accepted-ctrl', acceptedKey, 1),
          withdrawnSubmission('stopped-ctrl', 3)
        ]
      }
      const support = portable
        ? ({ supported: true, portable: true } as const)
        : ({ supported: true } as const)
      const errors: string[] = []
      const returned: string[] = []
      const sent: { itemId: string; expectedEpoch: string }[] = []
      const base = {
        sessionId: 'session-ctrl',
        capturePresentation: () => () => true,
        returnToComposer: (id: string) => returned.push(id),
        state,
        support,
        blocked: false,
        notify: { error: (text: string) => errors.push(text), message: () => {} },
        send: async (fields: { itemId: string; expectedEpoch: string }) => {
          sent.push(fields)
          return { kind: 'done' as const, value: { itemId: fields.itemId, epoch: 'e2' } }
        }
      }

      const oldRunner = createRunner()
      const oldView = oldRunner({ ...base, supportsJournalOnlyRewind: false })
      expect([...oldView.surface!.eligibleItemIds]).toEqual([acceptedId])
      await oldView.request(stoppedId, async () => {
        throw new Error('old host must not open confirm for stopped prompt')
      })
      expect(sent).toEqual([])

      const flipRunner = createRunner()
      const gate = Promise.withResolvers<boolean>()
      const beforeFlip = flipRunner({ ...base, supportsJournalOnlyRewind: true })
      expect([...beforeFlip.surface!.eligibleItemIds]).toEqual([acceptedId, stoppedId])
      const pendingFlip = beforeFlip.request(stoppedId, () => gate.promise)
      flipRunner({ ...base, supportsJournalOnlyRewind: false })
      gate.resolve(true)
      await pendingFlip
      expect(sent).toEqual([])
      expect(returned).toEqual([])
      expect(errors).toEqual(['invalid-target'])

      const okRunner = createRunner()
      const okView = okRunner({ ...base, supportsJournalOnlyRewind: true })
      await okView.request(stoppedId, async () => true)
      expect(sent).toEqual([{ itemId: stoppedId, expectedEpoch: 'e1' }])
      expect(returned).toEqual([stoppedId])

      const movedRunner = createRunner()
      const movedGate = Promise.withResolvers<boolean>()
      const movedErrors: string[] = []
      const movedBase = {
        ...base,
        supportsJournalOnlyRewind: true,
        notify: { error: (text: string) => movedErrors.push(text), message: () => {} }
      }
      const movedView = movedRunner({ ...movedBase, support: { ...support, inheritedThrough: 1 } })
      expect([...movedView.surface!.eligibleItemIds]).toEqual([stoppedId])
      const pendingMoved = movedView.request(stoppedId, () => movedGate.promise)
      movedRunner({ ...movedBase, support: { ...support, inheritedThrough: 3 } })
      movedGate.resolve(true)
      await pendingMoved
      expect(sent).toHaveLength(1)
      expect(movedErrors).toEqual(['invalid-target'])
    }
  })

  it('blocks portable B when an earlier rejected send was trimmed from items without false-blocking pre-floor, deleted, or hidden rejections', () => {
    const stoppedB = agentJournalSubmissionKey('stopped-b')
    const laterC = agentJournalSubmissionKey('later-c')
    const laterKey = codexKey('turn-2')
    const items = [
      userItem(stoppedB, 10),
      userItem(laterC, 11),
      acceptedTurn('turn-2', laterKey, 12)
    ]
    const subB = withdrawnSubmission('stopped-b', 10)
    const subC = acceptedSubmission('later-c', laterKey, 11)
    const trimmedA = withdrawnSubmission('trimmed-a', 1, { acceptedSequence: undefined })
    const deletedA = withdrawnSubmission('deleted-a', 7, { acceptedSequence: undefined })
    const hiddenQueued = withdrawnSubmission('hidden-q', 1, {
      queuedMessageId: 'card-1',
      acceptedSequence: undefined,
      ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), { surface: 'rejection' })
    })

    // Trimmed A before B -> C blocks portable B; without C, journal-only B stays allowed.
    expect(targets(items, [trimmedA, subB, subC])).toEqual([laterC])
    expect(targets([userItem(stoppedB, 10)], [trimmedA, subB])).toEqual([stoppedB])

    // Negative controls: pre-floor trimmed A, no earlier rejection, deleted inside loaded window, hidden queued handoff.
    expect(targets(items, [trimmedA, subB, subC], 5)).toEqual([stoppedB, laterC])
    expect(targets(items, [subB, subC])).toEqual([stoppedB, laterC])
    const itemsWithStop = [stopNote(agentJournalSubmissionKey('stop:keep'), 6), ...items]
    expect(targets(itemsWithStop, [deletedA, subB, subC], 5)).toEqual([stoppedB, laterC])
    expect(targets(items, [hiddenQueued, subB, subC])).toEqual([stoppedB, laterC])
  })
})
