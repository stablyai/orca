import { createInstance } from 'i18next'
import { describe, expect, it } from 'vitest'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { structuredAgentSessionStartFailureRowIdentity } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { withJoinedRestartRows } from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { latestNativeChatOrcaStopCut } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import {
  nativeChatInterruptedContinueState,
  NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
} from '#shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
import { isTextBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import { foldMobileNativeChatMessages } from '../projection/mobile-native-chat-render-data'
import { translate, type Translate } from '../../../../i18n/mobile-i18n'
import { mobileNativeChatUnsentNotices } from '../../status/mobile-native-chat-unsent-notices'
import {
  resolveMobileNativeChatRowProps,
  type MobileNativeChatRowLookups
} from '../projection/use-mobile-native-chat-row-props'
import { noticeWords } from './native-chat-notice-line-text'

const names = { hostName: 'MacBook Pro', agentName: 'Claude' }

function read(
  text: string,
  failure: AgentSessionFailureFact,
  { unsentMessage, t = translate }: { unsentMessage?: 'said' | 'unsaid'; t?: Translate } = {}
) {
  return noticeWords({ type: 'text', text, failure }, names, unsentMessage, t)
}

const EXIT = 'Claude stopped before it finished starting. Send your message to try again.'
const HOST_STOP = 'Claude never finished starting, so Orca stopped it.'
const STORAGE =
  "Claude couldn't start. Orca has no storage space left on the computer running this chat. Free some up, then send your message again."

// The saved texts are what released hosts wrote in chats, so they are written out, never computed.
describe('saved start-failure rows on the phone', () => {
  it.each<[string, string, AgentSessionFailureFact, string, string | undefined]>([
    [
      'an exit',
      EXIT,
      { kind: 'providerStartFailed', detail: { text: '(code 1)\nboom', audience: 'log' } },
      "Claude couldn't start. Send your message to try again.",
      'Claude exited while starting (code 1).\nboom'
    ],
    [
      "an older host's row without the agent's name",
      'The agent stopped before it finished starting. Send your message to try again.',
      { kind: 'providerStartFailed' },
      "Claude couldn't start. Send your message to try again.",
      undefined
    ],
    [
      'full storage',
      STORAGE,
      { kind: 'startFailed', startProblem: { reason: 'storageFull' } },
      "Claude couldn't start. Free up storage on MacBook Pro.",
      undefined
    ],
    [
      'a refused permission',
      "Claude couldn't start. Orca wasn't allowed to run a program or use a folder on the computer running this chat. Check the permissions there, then send your message again.",
      { kind: 'startFailed', startProblem: { reason: 'notAllowed' } },
      "Claude couldn't start. Check Orca's permissions on MacBook Pro.",
      "Orca wasn't allowed to run a program or use a folder on the computer running this chat."
    ],
    [
      'a missing program under /compact',
      "Claude couldn't start. A program it needs wasn't found on the computer running this chat. Run /compact again.",
      { kind: 'startFailed', startProblem: { reason: 'programMissing' } },
      "Claude couldn't start. A program it needs is missing on MacBook Pro. Run /compact again.",
      'Check that Claude starts in a terminal on MacBook Pro.'
    ],
    [
      'an open folder under /clear',
      "Claude couldn't start. The daemon/chat-relay folder in Orca's data folder isn't private. Run /clear again.",
      {
        kind: 'startFailed',
        startProblem: { reason: 'folderNotPrivate', folder: 'daemon/chat-relay' }
      },
      "Claude couldn't start. Other users can open Orca's data folder on MacBook Pro. Run /clear again.",
      "The daemon/chat-relay folder in Orca's data folder isn't private. Let only the user who runs Orca own and open it."
    ]
  ])('reads %s', (_case, text, failure, words, details) => {
    const notice = read(text, failure)
    expect(notice.text).toBe(words)
    expect(notice.details).toBe(details)
  })

  it('keeps the earlier-run sentence, and text its failure does not fully describe', () => {
    const earlier = "Couldn't stop Claude from before. Send your message again to try once more."
    const refusal = {
      code: 'agent_session_ownership_unknown',
      details: { reason: 'previousExitUnverifiable' }
    } as const
    expect(read(earlier, { kind: 'restartFailed', refusal }, { unsentMessage: 'unsaid' })).toEqual({
      text: earlier
    })
    const newer = 'Claude stopped before it finished starting. Update Orca, then send it again.'
    expect(read(newer, { kind: 'providerStartFailed' }, { unsentMessage: 'unsaid' })).toEqual({
      text: newer
    })
  })
})

describe('what a phone says about the message above a failed start', () => {
  function words(
    over: Partial<AgentJournalSubmission>,
    body: object = {},
    [text, failure]: [string, AgentSessionFailureFact] = [EXIT, { kind: 'providerStartFailed' }],
    redLine = true
  ) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only the fields given here.
    const items = [
      {
        itemId: agentJournalSubmissionKey('m1'),
        epoch: 'e',
        sequence: 1,
        revision: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }], ...body }
      },
      {
        itemId: agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity('g1')),
        epoch: 'e',
        sequence: 2,
        revision: 1,
        body: { kind: 'status', text, failure }
      }
    ] as unknown as AgentJournalRenderItem[]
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the red lines read only items and submissions.
    const journal = { items, submissions: [submission] } as unknown as NativeChatTurnJournal
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these rows belong to no turn, so only the red lines matter.
    const lookups = {
      resolveTurnRow: () => ({}),
      rowKeyOf: (message: NativeChatMessage) => message.id,
      runOwners: new Map(),
      taskListPredecessors: new Map(),
      unsentNotices: redLine
        ? mobileNativeChatUnsentNotices(journal, 'claude', translate).texts
        : new Map(),
      unsentHostUpdates: new Set()
    } as unknown as MobileNativeChatRowLookups
    return projectStructuredAgentSessionMessages(items, [], [submission])
      .map((message, index) => resolveMobileNativeChatRowProps(index, message, lookups))
      .filter(({ message }) => message.role === 'system')
      .map(({ message, unsentMessage }) => {
        const block = message.blocks.find(isTextBlock)!
        const { text, details } = noticeWords(block, names, unsentMessage, translate)
        return { text, details }
      })
  }

  const plain = [{ text: "Claude couldn't start. Send your message to try again." }]
  const stopped: [string, AgentSessionFailureFact] = [HOST_STOP, { kind: 'hostStopped' }]

  it('leaves "not sent" to the red line, and says it only when no line does', () => {
    expect(words({})).toEqual(plain)
    expect(words({}, {}, undefined, false)).toEqual([
      { text: "Claude couldn't start. Your message wasn't sent. Send it again." }
    ])
    expect(words({}, {}, stopped)).toEqual([
      {
        text: "Claude couldn't start. It took too long. Send your message to try again.",
        details: HOST_STOP
      }
    ])
  })

  it("claims nothing for an unknown delivery, Orca's own restart message or a command", () => {
    expect(words({ dispatchState: 'unknown' }, {}, undefined, false)).toEqual(plain)
    expect(words({ origin: 'host' }, { origin: 'restart-continuation' }, undefined, false)).toEqual(
      plain
    )
    for (const command of ['compact', 'clear']) {
      expect(words({}, { command }, stopped, false)).toEqual([
        { text: "Claude couldn't start. It took too long.", details: HOST_STOP }
      ])
    }
  })
})

it.each([
  ['en', "Claude couldn't start. Free up storage on MacBook Pro."],
  ['de', 'Claude konnte nicht gestartet werden. Gib Speicherplatz auf MacBook Pro frei.'],
  ['es', 'Claude no pudo iniciarse. Libera espacio de almacenamiento en MacBook Pro.'],
  ['fr', "Claude n'a pas pu démarrer. Libérez de l'espace de stockage sur MacBook Pro."],
  ['ja', 'Claude を起動できませんでした。MacBook Pro の空き容量を増やしてください。'],
  ['ko', 'Claude을(를) 시작하지 못했습니다. MacBook Pro의 저장 공간을 확보하세요.'],
  ['pt', 'Não foi possível iniciar Claude. Libere espaço de armazenamento em MacBook Pro.'],
  ['ru', 'Claude: запуск не удался. Освободите место на MacBook Pro.'],
  ['tr', 'Claude başlatılamadı. MacBook Pro üzerinde depolama alanı açın.'],
  ['zh', 'Claude 无法启动。请在 MacBook Pro 上释放存储空间'],
  ['zh-Hant', 'Claude 無法啟動。請在 MacBook Pro 上釋出儲存空間。']
])('fills the computer into the %s card', async (locale, words) => {
  const catalog = createInstance()
  await catalog.init({
    lng: locale,
    resources: {
      [locale]: { translation: await import(`../../../../i18n/locales/${locale}.json`) }
    },
    interpolation: { escapeValue: false }
  })
  const t: Translate = (key, _fallback, options) => catalog.t(key, options)
  expect(
    read(STORAGE, { kind: 'startFailed', startProblem: { reason: 'storageFull' } }, { t }).text
  ).toBe(words)
})

describe('joined restart notices on the phone', () => {
  const failure: AgentSessionFailureFact = {
    kind: 'providerStartFailed',
    detail: { text: '(code 1)\nboom', audience: 'log' }
  }
  const sub = (id: string, over?: Partial<AgentJournalSubmission>): AgentJournalSubmission => ({
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: 'fp-restart',
    dispatchState: 'rejected',
    providerItemId: null,
    reason: EXIT,
    rejection: failure,
    submittedAt: 10,
    resolvedAt: 20,
    handoverRecorded: true,
    origin: 'host',
    answeredInTurn: null,
    ...over
  })
  const base = (cause: 'quit' | 'update' | 'reboot' = 'quit'): AgentJournalRenderItem[] => [
    {
      itemId: 't1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      turnScope: { kind: 'thread' },
      body: { kind: 'turn', turnId: 't1', state: 'interrupted', completedAt: 1 }
    },
    {
      itemId: `orca:stale-session:s:shutdown-1-${cause}`,
      revision: 1,
      sequence: 2,
      observedAt: 2,
      turnScope: { kind: 'turn', turnItemId: 't1' },
      body: {
        kind: 'status',
        text: 'Orca stopped while this response was in progress.',
        tone: 'error',
        presentation: AGENT_SESSION_ORCA_STOP_PRESENTATION,
        orcaStop: { cause }
      }
    }
  ]
  const send = (id: string, sequence: number): AgentJournalRenderItem => ({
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
  const err = (key: string, sequence: number): AgentJournalRenderItem => ({
    itemId: agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(key)),
    revision: 1,
    sequence,
    observedAt: sequence,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'status',
      tone: 'error',
      ...agentSessionFailureWords(failure, { agentName: 'Claude', surface: 'row' })
    }
  })
  const note = (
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
  const phoneRows = (
    items: readonly AgentJournalRenderItem[],
    submissions: readonly AgentJournalSubmission[],
    continueAvailable = true
  ) => {
    const folded = foldMobileNativeChatMessages(
      projectStructuredAgentSessionMessages(items, [], submissions),
      'claude'
    )
    return withJoinedRestartRows({
      messages: folded,
      turnKeys: folded.map((row) => row.turnItemId)
    }).messages.map((message) =>
      noticeWords(
        message.blocks.find(isTextBlock)!,
        {
          ...names,
          continuation: {
            continueAvailable,
            offeredTurnItemId: continueAvailable ? 't1' : null,
            continueNow: () => {}
          }
        },
        undefined,
        translate
      )
    )
  }

  it('folds legacy triple and current pair into one stop notice with fact-only Details and Continue', () => {
    const pair = [...base('quit'), send('c1', 3), err('g1', 4)]
    const triple = [...pair, note('1', AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, 5, 'error')]
    for (const items of [pair, triple]) {
      const subs = [sub('c1')]
      const rows = phoneRows(items, subs)
      expect(rows).toEqual([
        {
          text: 'The app on MacBook Pro stopped while this response was in progress.',
          details:
            "Claude couldn't continue after the restart.\nClaude exited while starting (code 1).\nboom"
        }
      ])
      expect(rows[0]!.details).not.toContain('stopped before it finished starting')
      expect(rows[0]!.details).not.toContain('Send your message')
      expect(
        nativeChatInterruptedContinueState({
          capability: 'supported',
          cut: latestNativeChatOrcaStopCut(items, subs),
          isWorking: false,
          resuming: false,
          attempt: NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
        }).offeredTurnItemId
      ).toBe('t1')
    }
  })

  it('preserves update/reboot wording, successful join, separate refusal, unknown delivery, and old host fallback', () => {
    expect(phoneRows([...base('update'), send('c1', 3), err('g1', 4)], [sub('c1')])[0]!.text).toBe(
      'The app on MacBook Pro restarted for an update while this response was in progress.'
    )
    expect(phoneRows([...base('reboot'), send('c1', 3), err('g1', 4)], [sub('c1')])[0]!.text).toBe(
      'MacBook Pro restarted while this response was in progress.'
    )
    expect(
      phoneRows([...base('quit'), note('ok', AGENT_SESSION_RESTART_CONTINUATION_NOTE, 3)], [])
    ).toEqual([
      {
        text: 'The app on MacBook Pro stopped while this response was in progress. The agent was asked to continue after the restart.'
      }
    ])
    expect(
      phoneRows(
        [
          ...base('quit'),
          send('c1', 3),
          note('ref', AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE, 4, 'error')
        ],
        [sub('c1')]
      )
    ).toHaveLength(2)
    const unknownItems = [
      ...base('quit'),
      send('c1', 3),
      note('unk', AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE, 4, 'warning')
    ]
    const unknownSubs = [sub('c1', { dispatchState: 'unknown', handedOverAt: 15 })]
    expect(phoneRows(unknownItems, unknownSubs)).toHaveLength(2)
    expect(latestNativeChatOrcaStopCut(unknownItems, unknownSubs)).toBeNull()
    expect(
      phoneRows([...base('quit'), send('c1', 3), err('g1', 4)], [sub('c1')], false)[0]!.text
    ).toBe(
      'The app on MacBook Pro stopped while this response was in progress. You can continue in this conversation.'
    )
  })
})
