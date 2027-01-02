import { describe, expect, it } from 'vitest'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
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
import { nativeChatFailureNotice } from './native-chat-failure-notice-text'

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
      "Claude couldn't start. Something it needs is missing on MacBook Pro.",
      undefined
    ],
    [
      'a missing program with its exit and output',
      "Claude couldn't start. A program it needs wasn't found on the computer running this chat. Check that Claude starts in a terminal there, then send your message again.",
      {
        kind: 'startFailed',
        startProblem: { reason: 'programMissing' },
        detail: { text: '(code 127)\nnode: not found', audience: 'log' }
      },
      "Claude couldn't start. Something it needs is missing on MacBook Pro.",
      'Claude exited while starting (code 127).\nnode: not found'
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
      "Claude couldn't start. Something it needs is missing on MacBook Pro. Run /compact again.",
      undefined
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
