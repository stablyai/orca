import { describe, expect, it } from 'vitest'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionStartFailureRowIdentity } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { stripNoiseMessages } from '#shared/native-chat/transcript/messages/native-chat-noise'
import {
  isContinuedStop,
  joinedRestartFailure,
  withJoinedRestartRows
} from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { latestNativeChatOrcaStopCut } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { latestNativeChatUsageLimitCut } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  nativeChatInterruptedContinueState,
  NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
} from '#shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
import { agentSessionRestartFailureDetails } from '#shared/agent-session/failures/agent-session-start-notice-words'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { sayAgentSessionFailureEnglish } from '#shared/agent-session/failures/agent-session-failure-copy'
import { sayAgentSessionStartNoticeTranslated } from '@/lib/agent-session/failure-text/agent-session-start-failure-words-text'
import { nativeChatOrcaStopWords } from './native-chat-orca-stop-words-text'
import { nativeChatFailureNotice } from './native-chat-failure-notice-text'
import { noteRevisedInPlace } from '#shared/agent-session/view/revised-in-place-lists'
import { isTextBlock } from '#shared/native-chat/native-chat-types'

const t = (_key: string, fallback: string): string => fallback

function read(
  text: string,
  failure: AgentSessionFailureFact | undefined,
  {
    unsentMessage = 'unsaid',
    agentName = 'Claude'
  }: { unsentMessage?: 'said' | 'unsaid' | null; agentName?: string } = {}
) {
  return nativeChatFailureNotice({
    text,
    failure,
    agentName,
    hostLabel: 'MacBook Pro',
    remoteHost: true,
    unsentMessage: unsentMessage ?? undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these cases read only the English fallback.
    t: t as Parameters<typeof nativeChatFailureNotice>[0]['t']
  })
}

// The texts are what released hosts saved in chats, so they are written out, never computed.
describe('saved start-failure rows', () => {
  it.each<[string, string, AgentSessionFailureFact, string, string | undefined]>([
    [
      'an exit',
      'Claude stopped before it finished starting. Send your message to try again.',
      { kind: 'providerStartFailed', detail: { text: '(code 1)\nboom', audience: 'log' } },
      "Claude couldn't start. Your message wasn't sent. Send it again.",
      'Claude exited while starting (code 1).\nboom'
    ],
    [
      'a signal',
      'The agent stopped before it finished starting. Send your message to try again.',
      { kind: 'providerStartFailed', detail: { text: '(signal SIGTERM)', audience: 'log' } },
      "Claude couldn't start. Your message wasn't sent. Send it again.",
      'Claude exited while starting (signal SIGTERM).'
    ],
    [
      'a report with no exit status',
      'Claude stopped before it finished starting. Send your message to try again.',
      { kind: 'providerStartFailed', detail: { text: 'boom (code 1)', audience: 'log' } },
      "Claude couldn't start. Your message wasn't sent. Send it again.",
      'boom (code 1)'
    ],
    [
      'an exit with no report',
      'The agent stopped before it finished starting. Send your message to try again.',
      { kind: 'providerStartFailed' },
      "Claude couldn't start. Your message wasn't sent. Send it again.",
      undefined
    ],
    [
      'a timed-out request',
      'Claude took too long to start (no response to initialize after 60s). Send your message to try again. If this keeps happening, the computer running this chat may be overloaded.',
      { kind: 'startFailed', requestTimeout: { method: 'initialize', timeoutMs: 60_000 } },
      "Claude couldn't start. It took too long, so your message wasn't sent. Send it again.",
      'Claude took too long to start (no response to initialize after 60s). If this keeps happening, the computer running this chat may be overloaded.'
    ],
    [
      'a start stopped by the host',
      'Claude never finished starting, so Orca stopped it.',
      { kind: 'hostStopped' },
      "Claude couldn't start. It took too long, so your message wasn't sent. Send it again.",
      'Claude never finished starting, so Orca stopped it.'
    ],
    [
      'an earlier run still open',
      "Couldn't stop Claude from before. Send your message again to try once more.",
      {
        kind: 'restartFailed',
        refusal: {
          code: 'agent_session_ownership_unknown',
          details: { reason: 'previousExitUnverifiable' }
        }
      },
      "Couldn't stop Claude from before. Send your message again to try once more.",
      undefined
    ],
    [
      'a failed preparation',
      "Orca couldn't prepare Claude to start on the computer running this chat. Send your message to try again.",
      { kind: 'launchPreparationFailed', detail: { text: 'EACCES', audience: 'log' } },
      "Claude couldn't start. Your message wasn't sent. Send it again.",
      "Orca couldn't prepare Claude to start on the computer running this chat.\nEACCES"
    ],
    [
      'a missing program',
      "Claude couldn't start. A program it needs wasn't found on the computer running this chat. Check that Claude starts in a terminal there, then send your message again.",
      { kind: 'startFailed', startProblem: { reason: 'programMissing' } },
      "Claude couldn't start. A program it needs is missing on MacBook Pro.",
      'Check that Claude starts in a terminal on MacBook Pro.'
    ],
    [
      'a refused permission',
      "Claude couldn't start. Orca wasn't allowed to run a program or use a folder on the computer running this chat. Check the permissions there, then send your message again.",
      { kind: 'startFailed', startProblem: { reason: 'notAllowed' } },
      "Claude couldn't start. Check Orca's permissions on MacBook Pro.",
      "Orca wasn't allowed to run a program or use a folder on the computer running this chat."
    ],
    [
      'full storage',
      "Claude couldn't restart. Orca has no storage space left on the computer running this chat. Free some up, then send your message again.",
      { kind: 'restartFailed', startProblem: { reason: 'storageFull' } },
      "Claude couldn't start. Free up storage on MacBook Pro.",
      undefined
    ],
    [
      'a folder open to others',
      "Claude couldn't start. The daemon/chat-relay folder in Orca's data folder isn't private. Let only the user who runs Orca own and open it, then send your message again.",
      {
        kind: 'startFailed',
        startProblem: { reason: 'folderNotPrivate', folder: 'daemon/chat-relay' }
      },
      "Claude couldn't start. Other users can open Orca's data folder on MacBook Pro.",
      "The daemon/chat-relay folder in Orca's data folder isn't private. Let only the user who runs Orca own and open it."
    ]
  ])('reads %s', (_case, text, failure, words, details) => {
    const notice = read(text, failure)
    expect(notice.text).toBe(words)
    expect(notice.details).toBe(details)
  })

  it('names Codex when its own server still holds the conversation', () => {
    const text =
      "Orca's own Codex server still holds this conversation. Close your other Codex chats, wait about two minutes, then try again."
    expect(read(text, { kind: 'conversationHeldByOrcaServer' }, { agentName: 'Codex' })).toEqual({
      text: "Codex couldn't start. Close your other Codex chats, wait two minutes, then retry.",
      details: "Orca's own Codex server still holds this conversation."
    })
  })

  it('says nothing about delivery when no unsent message is attached', () => {
    const attached = { unsentMessage: null }
    expect(
      read(
        'Claude stopped before it finished starting. Send your message to try again.',
        { kind: 'providerStartFailed' },
        attached
      ).text
    ).toBe("Claude couldn't start. Send your message to try again.")
    expect(
      read('Claude never finished starting, so Orca stopped it.', { kind: 'hostStopped' }, attached)
        .text
    ).toBe("Claude couldn't start. It took too long.")
  })

  it('leaves "not sent" to the line above the card that already says it', () => {
    const above = { unsentMessage: 'said' } as const
    expect(
      read(
        'Claude stopped before it finished starting. Send your message to try again.',
        { kind: 'providerStartFailed' },
        above
      )
    ).toEqual({ text: "Claude couldn't start. Send your message to try again." })
    expect(
      read('Claude never finished starting, so Orca stopped it.', { kind: 'hostStopped' }, above)
        .text
    ).toBe("Claude couldn't start. It took too long. Send your message to try again.")
  })

  it.each<[string, AgentSessionFailureFact, string, string | undefined]>([
    [
      "Claude couldn't start. A program it needs wasn't found on the computer running this chat. Run /compact again.",
      { kind: 'startFailed', startProblem: { reason: 'programMissing' } },
      "Claude couldn't start. A program it needs is missing on MacBook Pro. Run /compact again.",
      'Check that Claude starts in a terminal on MacBook Pro.'
    ],
    [
      "Claude couldn't start. Orca has no storage space left on the computer running this chat. Run /clear again.",
      { kind: 'startFailed', startProblem: { reason: 'storageFull' } },
      "Claude couldn't start. Free up storage on MacBook Pro. Run /clear again.",
      undefined
    ],
    [
      "Claude couldn't start. The computer running this chat took too long. Run /compact again.",
      { kind: 'startFailed', startProblem: { reason: 'noAnswer' } },
      "Claude couldn't start. It took too long. Run /compact again.",
      'If this keeps happening, the computer running this chat may be overloaded.\nOn Linux, its user service (systemd) may not be answering.'
    ]
  ])('never tells a command to send a message: %s', (text, failure, words, details) => {
    expect(read(text, failure, { unsentMessage: null })).toEqual({ text: words, details })
  })

  it('keeps a command, a setup step and text the fact does not fully describe', () => {
    expect(
      read('Claude stopped before it finished starting. Run /compact again.', {
        kind: 'providerStartFailed'
      }).text
    ).toBe("Claude couldn't start. Run /compact again.")
    const saved =
      "Claude couldn't start. Saved Arguments include a prompt. Edit them in Settings > Agents > Arguments. Send your message to try again."
    const argumentProblem = {
      agent: 'Claude',
      option: '--print',
      problem: 'positionalPrompt'
    } as const
    expect(read(saved, { kind: 'startFailed', argumentProblem }).text).toBe(saved)
    const newer = 'Claude stopped before it finished starting. Update Orca, then send it again.'
    expect(read(newer, { kind: 'providerStartFailed' })).toEqual({ text: newer })
  })
})

describe('which failure row answers an unsent message', () => {
  const failure = { kind: 'providerStartFailed' } as const
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only the fields given here.
  const items = [
    {
      itemId: agentJournalSubmissionKey('m1'),
      epoch: 'e',
      sequence: 1,
      revision: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
    },
    {
      itemId: agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity('g1')),
      epoch: 'e',
      sequence: 2,
      revision: 1,
      body: { kind: 'status', text: 'Claude stopped before it finished starting.', failure }
    }
  ] as unknown as AgentJournalRenderItem[]

  function answered(
    over: Partial<AgentJournalSubmission>,
    rows: AgentJournalRenderItem[] = items
  ): (string | undefined)[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only the fields given here.
    const submission = {
      clientMessageId: 'm1',
      payloadFingerprint: 'f',
      dispatchState: 'rejected',
      submittedAt: 1,
      resolvedAt: 2,
      acceptedSequence: 1,
      reason: null,
      rejection: failure,
      origin: 'client',
      ...over
    } as unknown as AgentJournalSubmission
    return projectStructuredAgentSessionMessages(rows, [], [submission])
      .filter((message) => message.role === 'system')
      .map((message) => message.answersUnsent)
  }

  it('marks it only while the message is shown as not sent', () => {
    expect(answered({})).toEqual([agentJournalSubmissionKey('m1')])
    expect(answered({ dispatchState: 'unknown' })).toEqual([undefined])
  })

  it("makes no claim under Orca's own hidden restart continuation", () => {
    const [send, failed] = items
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only the fields given here.
    const continuation = {
      ...send,
      body: { ...send.body, origin: 'restart-continuation' }
    } as AgentJournalRenderItem
    expect(answered({ origin: 'host' }, [continuation, failed])).toEqual([undefined])
    // An older host's row may not say who sent it.
    expect(answered({ origin: undefined }, [continuation, failed])).toEqual([undefined])
  })
})

describe('joined restart-failure notices and Continue guard', () => {
  const startFailure: AgentSessionFailureFact = {
    kind: 'providerStartFailed',
    detail: { text: '(code 1)\nboom', audience: 'log' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these cases read only the English fallback.
  const tTranslate = ((_key: string, fallback: string, values?: Record<string, string>) =>
    values
      ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => values[k] ?? '')
      : fallback) as Parameters<typeof nativeChatFailureNotice>[0]['t']
  const turnItem = (id = 'turn-1', outcome?: 'failure'): AgentJournalRenderItem => ({
    itemId: id,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'turn',
      turnId: id,
      state: outcome ? 'completed' : 'interrupted',
      ...(outcome ? { outcome } : {}),
      completedAt: 1
    }
  })
  const stopItem = (
    cause: 'quit' | 'update' | 'reboot' | 'move' = 'quit'
  ): AgentJournalRenderItem => ({
    itemId: `orca:stale-session:s:shutdown-1-${cause}`,
    revision: 1,
    sequence: 2,
    observedAt: 2,
    turnScope: { kind: 'turn', turnItemId: 'turn-1' },
    body: {
      kind: 'status',
      text: 'Orca stopped while this response was in progress.',
      tone: 'error',
      presentation: AGENT_SESSION_ORCA_STOP_PRESENTATION,
      orcaStop: { cause }
    }
  })
  const contItem = (id: string, sequence: number): AgentJournalRenderItem => ({
    itemId: agentJournalSubmissionKey(id),
    revision: 1,
    sequence,
    observedAt: sequence,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'message',
      role: 'user',
      origin: 'restart-continuation',
      blocks: [{ type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_MESSAGE }]
    }
  })
  const contSub = (id: string, over?: Partial<AgentJournalSubmission>): AgentJournalSubmission => ({
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: 'fp-restart',
    dispatchState: 'rejected',
    providerItemId: null,
    reason: 'Claude stopped before it finished starting. Send your message to try again.',
    rejection: startFailure,
    submittedAt: 10,
    resolvedAt: 20,
    handoverRecorded: true,
    origin: 'host',
    answeredInTurn: null,
    ...over
  })
  const startErr = (
    key: string,
    sequence: number,
    failure: AgentSessionFailureFact = startFailure,
    turnScope: AgentJournalRenderItem['turnScope'] = { kind: 'thread' }
  ): AgentJournalRenderItem => ({
    itemId: agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(key)),
    revision: 1,
    sequence,
    observedAt: sequence,
    turnScope,
    body: {
      kind: 'status',
      tone: 'error',
      ...agentSessionFailureWords(failure, { agentName: 'Claude', surface: 'row' })
    }
  })
  const noteItem = (
    id: string,
    text: string,
    sequence: number,
    tone?: 'error' | 'warning'
  ): AgentJournalRenderItem => ({
    itemId: `orca:restart-continuation:s:${id}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    turnScope: { kind: 'thread' },
    body: { kind: 'status', text, ...(tone ? { tone } : {}) }
  })
  const projectJoined = (
    items: readonly AgentJournalRenderItem[],
    subs: readonly AgentJournalSubmission[]
  ) => {
    const messages = stripNoiseMessages(projectStructuredAgentSessionMessages(items, [], subs))
    return withJoinedRestartRows({ messages, turnKeys: messages.map((m) => m.turnItemId) })
  }

  it.each([
    ['legacy refused triple', AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, false],
    ['legacy not-connected triple', AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE, false],
    ['legacy refused before start-error', AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, true],
    ['current pair (post-#95610)', null, false]
  ])(
    'folds %s into one stop card with fact-only Details and Continue',
    (_name, noteText, noteFirst) => {
      const items = [
        turnItem(),
        stopItem('quit'),
        contItem('c1', 3),
        ...(noteText && noteFirst ? [noteItem('n1', noteText, 4, 'error')] : []),
        startErr('g1', noteFirst ? 5 : 4),
        ...(noteText && !noteFirst ? [noteItem('n1', noteText, 5, 'error')] : [])
      ]
      const subs = [contSub('c1')]
      const joined = projectJoined(items, subs)
      expect(joined.messages).toHaveLength(1)
      const block = joined.messages[0]!.blocks.find(isTextBlock)!
      expect(joinedRestartFailure(block)?.failure).toEqual(startFailure)
      expect(
        nativeChatOrcaStopWords(
          { cause: block.orcaStop!.cause, continued: isContinuedStop(block) },
          { machine: 'MacBook Pro', remoteHost: false, continueAvailable: true },
          tTranslate
        )
      ).toEqual({ title: 'Response interrupted', detail: 'The app was closed on MacBook Pro.' })
      const details = agentSessionRestartFailureDetails(
        joinedRestartFailure(block)?.failure,
        { agentName: 'Claude', hostName: 'MacBook Pro' },
        sayAgentSessionFailureEnglish,
        sayAgentSessionStartNoticeTranslated
      )
      expect(details).toBe(
        "Claude couldn't continue after the restart.\nClaude exited while starting (code 1).\nboom"
      )
      expect(details).not.toContain('stopped before it finished starting')
      expect(details).not.toContain('Send your message')
      const cut = latestNativeChatOrcaStopCut(items, subs)
      expect(cut).toEqual({ turnItemId: 'turn-1', cause: 'quit', refusedContinuationId: 'c1' })
      expect(
        nativeChatInterruptedContinueState({
          capability: 'supported',
          cut,
          isWorking: false,
          resuming: false,
          attempt: NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
        }).offeredTurnItemId
      ).toBe('turn-1')
    }
  )

  it('re-enables Continue on each new proven refusal and settles to continued on success', () => {
    const base = [turnItem(), stopItem('quit')]
    const s0 = nativeChatInterruptedContinueState({
      capability: 'supported',
      cut: latestNativeChatOrcaStopCut(base, []),
      isWorking: false,
      resuming: false,
      attempt: NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
    })
    const asked1 = { asked: s0.offeredKey, failedOn: null }
    const items1 = [...base, contItem('c1', 3), startErr('g1', 4)]
    expect(
      latestNativeChatOrcaStopCut(items1, [
        contSub('c1', { dispatchState: 'pending', resolvedAt: null })
      ])
    ).toBeNull()
    const subs1 = [contSub('c1', { submittedAt: 10, resolvedAt: 20 })]
    const s1 = nativeChatInterruptedContinueState({
      capability: 'supported',
      cut: latestNativeChatOrcaStopCut(items1, subs1),
      isWorking: false,
      resuming: false,
      attempt: asked1
    })
    expect(s1.offeredTurnItemId).toBe('turn-1')
    expect(s1.offeredKey).not.toBe(asked1.asked)
    const items2 = [...items1, contItem('c2', 5), startErr('g2', 6)]
    const subs2 = [...subs1, contSub('c2', { submittedAt: 30, resolvedAt: 40 })]
    expect(
      nativeChatInterruptedContinueState({
        capability: 'supported',
        cut: latestNativeChatOrcaStopCut(items2, subs2),
        isWorking: false,
        resuming: false,
        attempt: { asked: s1.offeredKey, failedOn: null }
      }).offeredTurnItemId
    ).toBe('turn-1')
    expect(projectJoined(items2, subs2).messages).toHaveLength(1)
    const items3 = [
      ...items2,
      contItem('c3', 7),
      noteItem('n3', AGENT_SESSION_RESTART_CONTINUATION_NOTE, 8)
    ]
    const subs3 = [
      ...subs2,
      contSub('c3', { dispatchState: 'accepted', submittedAt: 50, resolvedAt: 60 })
    ]
    expect(latestNativeChatOrcaStopCut(items3, subs3)).toBeNull()
    const joined3 = projectJoined(items3, subs3)
    expect(joined3.messages).toHaveLength(1)
    expect(isContinuedStop(joined3.messages[0]!.blocks.find(isTextBlock)!)).toBe(true)
  })

  it('never folds by proximity, newer user send, incompatible scope, setup failure, move stop, or separate refusal', () => {
    expect(
      projectJoined([turnItem(), stopItem('quit'), startErr('g1', 3)], []).messages
    ).toHaveLength(2)
    expect(
      projectJoined(
        [
          turnItem(),
          stopItem('quit'),
          contItem('c1', 3),
          noteItem('n1', AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, 4, 'error')
        ],
        [contSub('c1')]
      ).messages
    ).toHaveLength(2)
    const userSend: AgentJournalRenderItem = {
      itemId: agentJournalSubmissionKey('u2'),
      revision: 1,
      sequence: 3,
      observedAt: 3,
      turnScope: { kind: 'thread' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'new work' }] }
    }
    const userSub = contSub('u2', { origin: 'client', payloadFingerprint: 'fp-user' })
    const afterUser = [turnItem(), stopItem('quit'), userSend, startErr('g1', 4)]
    expect(projectJoined(afterUser, [userSub]).messages).toHaveLength(3)
    expect(latestNativeChatOrcaStopCut(afterUser, [userSub])).toBeNull()
    expect(
      projectJoined(
        [
          turnItem(),
          stopItem('quit'),
          contItem('c1', 3),
          startErr('g1', 4, startFailure, { kind: 'turn', turnItemId: 'turn-other' })
        ],
        [contSub('c1')]
      ).messages
    ).toHaveLength(2)
    expect(
      projectJoined(
        [
          turnItem(),
          stopItem('quit'),
          contItem('c1', 3),
          startErr('g1', 4, { kind: 'notSignedIn' })
        ],
        [contSub('c1')]
      ).messages
    ).toHaveLength(2)
    expect(
      projectJoined(
        [turnItem(), stopItem('move'), contItem('c1', 3), startErr('g1', 4)],
        [contSub('c1')]
      ).messages
    ).toHaveLength(2)
  })

  it('preserves unknown delivery, old-host safety, update/reboot titles, usage-limit isolation, and streaming identity', () => {
    const unknownItems = [
      turnItem(),
      stopItem('quit'),
      contItem('c1', 3),
      noteItem('u1', AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE, 4, 'warning')
    ]
    const unknownSubs = [contSub('c1', { dispatchState: 'unknown', handedOverAt: 15 })]
    expect(projectJoined(unknownItems, unknownSubs).messages).toHaveLength(2)
    expect(latestNativeChatOrcaStopCut(unknownItems, unknownSubs)).toBeNull()
    const oldHostSubs = [
      contSub('c1', {
        origin: undefined,
        handoverRecorded: undefined,
        rejection: { kind: 'providerStartFailed' }
      })
    ]
    expect(
      latestNativeChatOrcaStopCut(
        [turnItem(), stopItem('quit'), contItem('c1', 3), startErr('g1', 4)],
        oldHostSubs
      )
    ).toBeNull()
    for (const [cause, expectedTitle] of [
      ['update', 'Restarted for an update'],
      ['reboot', 'Your computer restarted']
    ] as const) {
      const joined = projectJoined(
        [turnItem(), stopItem(cause), contItem('c1', 3), startErr('g1', 4)],
        [contSub('c1')]
      )
      expect(joined.messages).toHaveLength(1)
      expect(
        nativeChatOrcaStopWords(
          {
            cause: joined.messages[0]!.blocks.find(isTextBlock)!.orcaStop!.cause,
            continued: false
          },
          { machine: 'MacBook Pro', remoteHost: false, continueAvailable: true },
          tTranslate
        ).title
      ).toBe(expectedTitle)
    }
    const limitItems: AgentJournalRenderItem[] = [
      turnItem('turn-limit', 'failure'),
      {
        itemId: 'limit-row',
        revision: 1,
        sequence: 2,
        observedAt: 2,
        turnScope: { kind: 'turn', turnItemId: 'turn-limit' },
        body: {
          kind: 'status',
          tone: 'warning',
          ...agentSessionFailureWords(
            { kind: 'usageLimitReached', usageLimit: { window: 'session' } },
            { agentName: 'Claude', surface: 'row' }
          )
        }
      },
      contItem('c1', 3)
    ]
    expect(latestNativeChatUsageLimitCut(limitItems, [contSub('c1')])).toBeNull()
    const streamItems: AgentJournalRenderItem[] = [
      turnItem(),
      stopItem('quit'),
      contItem('c1', 3),
      startErr('g1', 4),
      {
        itemId: 'reply-1',
        revision: 1,
        sequence: 5,
        observedAt: 5,
        turnScope: { kind: 'thread' },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'a' }] }
      }
    ]
    const messages1 = stripNoiseMessages(
      projectStructuredAgentSessionMessages(streamItems, [], [contSub('c1')])
    )
    const turnKeys = messages1.map((m) => m.turnItemId)
    const joined1 = withJoinedRestartRows({ messages: messages1, turnKeys })
    const messages2 = messages1.slice()
    messages2[2] = { ...messages2[2]!, blocks: [{ type: 'text', text: 'ab' }] }
    noteRevisedInPlace(messages2, messages1, [2])
    const joined2 = withJoinedRestartRows({ messages: messages2, turnKeys })
    expect(joined2.messages[0]).toBe(joined1.messages[0])
    expect(joined2.messages).toHaveLength(2)
  })
})
