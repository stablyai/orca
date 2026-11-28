// A cut memory save is never offered or continued: quit/restart markers, the chat's Continue (desktop
// and phone) and a usage-limit cut, whichever way the turn names its opener.
import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { latestNativeChatOrcaStopCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { latestNativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { orcaStopRowBody } from './structured-agent-session-orca-stop-row'
import { structuredAgentSessionResumeWork } from './structured-agent-session-working-at-teardown'

const OPENER = agentJournalSubmissionKey('1800000000000-0000000000000000000000000000000a')
const TURN = 'turn-row'

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody,
  turnItemId?: string
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body,
    ...(turnItemId ? { turnScope: { kind: 'turn' as const, turnItemId } } : {})
  }
}

const opener = (memorySave: boolean): AgentJournalItemBody => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'opener' }],
  ...(memorySave ? { origin: 'memory-save' as const } : {})
})

const turnBody = (
  state: 'running' | 'interrupted' | 'completed',
  userItemId: string,
  outcome?: 'failure'
): AgentJournalItemBody => ({
  kind: 'turn',
  turnId: 'provider-turn',
  state,
  userItemId,
  startedAt: 1,
  ...(outcome ? { outcome, completedAt: 2 } : {})
})

/** The opener, its turn and the turn's cut row; `userItemId` as the provider names it. */
function cutChat(input: {
  memorySave: boolean
  cut: 'quit' | 'usage-limit'
  userItemId?: string
}): AgentJournalRenderItem[] {
  const named = input.userItemId ?? OPENER
  return [
    item(OPENER, 1, opener(input.memorySave)),
    item(
      TURN,
      2,
      input.cut === 'quit'
        ? turnBody('interrupted', named)
        : turnBody('completed', named, 'failure')
    ),
    item(
      'cut-row',
      3,
      input.cut === 'quit'
        ? orcaStopRowBody(undefined, 'quit')
        : {
            kind: 'status',
            ...agentSessionFailureWords(
              agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: 10 } }),
              { surface: 'row' }
            )
          },
      TURN
    )
  ]
}

describe('Continue on a cut turn (desktop and phone)', () => {
  it.each([
    ['its own key', undefined],
    // Codex after a restore names its own user item, which carries no Orca origin.
    ['a provider key', 'codex:thread:turn:0']
  ])(
    'is offered for an ordinary turn and never for a memory save, opener named by %s',
    (_, key) => {
      const ordinary = cutChat({ memorySave: false, cut: 'quit', userItemId: key })
      expect(latestNativeChatOrcaStopCut(ordinary, [])).toEqual({ turnItemId: TURN, cause: 'quit' })
      expect(
        latestNativeChatOrcaStopCut(cutChat({ memorySave: true, cut: 'quit', userItemId: key }), [])
      ).toBeNull()

      const limited = cutChat({ memorySave: false, cut: 'usage-limit', userItemId: key })
      expect(latestNativeChatUsageLimitCut(limited, [])).toMatchObject({ turnItemId: TURN })
      expect(
        latestNativeChatUsageLimitCut(
          cutChat({ memorySave: true, cut: 'usage-limit', userItemId: key }),
          []
        )
      ).toBeNull()
    }
  )

  it('reads the opener through an indexed body lookup when the window lacks it', () => {
    const [, turn, cut] = cutChat({ memorySave: true, cut: 'quit' })
    const bodyOf = (id: string) => (id === OPENER ? opener(true) : undefined)
    expect(latestNativeChatOrcaStopCut([turn!, cut!], [], bodyOf)).toBeNull()
  })

  it('does not take an earlier save as the opener of a provider-opened turn after it', () => {
    const items = [
      item(OPENER, 1, opener(true)),
      item('save-turn', 2, turnBody('completed', OPENER)),
      // A turn the provider opened itself, then cut by a quit.
      item(TURN, 3, turnBody('interrupted', 'p:unknown')),
      item('cut-row', 4, orcaStopRowBody(undefined, 'quit'), TURN)
    ]
    expect(latestNativeChatOrcaStopCut(items, [])).toEqual({ turnItemId: TURN, cause: 'quit' })
  })
})

describe('the restart offer a quit records', () => {
  const scope = { isCurrentItem: () => true, owesSend: () => true }

  it('resumes a running ordinary turn and never a running memory save', () => {
    const running = (memorySave: boolean) => [
      item(OPENER, 1, opener(memorySave)),
      item(TURN, 2, turnBody('running', OPENER))
    ]
    expect(structuredAgentSessionResumeWork(running(false), [], scope)).toEqual({
      kind: 'turn',
      id: 'provider-turn'
    })
    expect(structuredAgentSessionResumeWork(running(true), [], scope)).toBeNull()
  })

  it('never resumes a memory save sent but not yet answered', () => {
    const send: AgentJournalSubmission = {
      clientMessageId: '1800000000000-0000000000000000000000000000000a',
      fence: 1,
      payloadFingerprint: 'f',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: null
    }
    expect(
      structuredAgentSessionResumeWork([item(OPENER, 1, opener(false))], [send], scope)
    ).toEqual({
      kind: 'submission',
      id: send.clientMessageId
    })
    expect(
      structuredAgentSessionResumeWork([item(OPENER, 1, opener(true))], [send], scope)
    ).toBeNull()
  })

  it('does not anchor a settled memory save as the last request', () => {
    const settled = [
      item(OPENER, 1, opener(true)),
      item(TURN, 2, turnBody('completed', OPENER, 'failure'))
    ]
    expect(structuredAgentSessionResumeWork(settled, [], scope)).toBeNull()
  })
})
