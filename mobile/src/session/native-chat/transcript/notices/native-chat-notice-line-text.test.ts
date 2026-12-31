import { createInstance } from 'i18next'
import { describe, expect, it } from 'vitest'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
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
import { isTextBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  nativeChatRevisedRowsInDrawOrder,
  nativeChatRowsInDrawOrder
} from '#shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { projectionBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { withJoinedRestartRows } from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { translate, type Translate } from '../../../../i18n/mobile-i18n'
import { mobileNativeChatUnsentNotices } from '../../status/mobile-native-chat-unsent-notices'
import {
  resolveMobileNativeChatRowProps,
  type MobileNativeChatRowLookups
} from '../projection/use-mobile-native-chat-row-props'
import { projectMobileNativeChatMessages } from '../projection/mobile-native-chat-projection'
import {
  linkMobileStreamedTail,
  projectMobileNativeChatTransientData
} from '../projection/use-mobile-native-chat-transient-data'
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
  if (locale === 'de') {
    expect(
      noticeWords(
        joinedStop('quit', { restartFailure: { kind: 'providerStartFailed' } }),
        stopView('MacBook Pro'),
        undefined,
        t
      ).text
    ).toBe('Antwort unterbrochen. Die App wurde auf MacBook Pro geschlossen.')
  }
})

const joinedStop = (
  cause: 'quit' | 'crash' | 'update',
  over?: { restartFailure?: AgentSessionFailureFact; restartContinued?: true }
) =>
  Object.assign({ type: 'text' as const, text: 's', orcaStop: { cause, turnItemId: 't1' } }, over)

const stopView = (hostName: string | null, continueAvailable = true) => ({
  hostName,
  agentName: 'Claude',
  continuation: { continueAvailable, offeredTurnItemId: 't1', continueNow: () => {} }
})

describe('joined restart notices and streamed join cost on the phone', () => {
  it('formats joined stops on phone and does 0 extra stop checks on streamed tail edits at N=300 and N=3000', () => {
    const failure: AgentSessionFailureFact = {
      kind: 'providerStartFailed',
      detail: { text: '(code 1)\nboom', audience: 'log' }
    }
    const expDetails =
      "Claude couldn't continue after the restart.\nClaude exited while starting (code 1).\nboom"
    for (const [cause, host, cont, text] of [
      ['quit', 'MacBook Pro', true, 'Response interrupted. The app was closed on MacBook Pro.'],
      ['quit', null, true, 'Response interrupted. The app stopped on the remote server.'],
      [
        'quit',
        'MacBook Pro',
        false,
        'Response interrupted. The app was closed on MacBook Pro. You can continue in this conversation.'
      ],
      ['crash', 'MacBook Pro', true, 'Response interrupted. The app restarted on MacBook Pro.'],
      [
        'update',
        'MacBook Pro',
        true,
        'The app on MacBook Pro restarted for an update while this response was in progress.'
      ]
    ] as const) {
      expect(
        noticeWords(
          joinedStop(cause, { restartFailure: failure }),
          stopView(host, cont),
          undefined,
          translate
        )
      ).toEqual({ text, details: expDetails, startCard: true })
    }
    expect(
      noticeWords(
        joinedStop('quit', { restartContinued: true }),
        stopView('MacBook Pro'),
        undefined,
        translate
      ).text
    ).toBe(
      'The app on MacBook Pro stopped while this response was in progress. The agent was asked to continue after the restart.'
    )
    const run = (
      msgs: readonly NativeChatMessage[],
      order: readonly number[],
      prior?: {
        structure: readonly NativeChatMessage[]
        turnKeys: readonly (string | undefined)[]
        drawOrder: readonly number[]
      }
    ) => {
      linkMobileStreamedTail(msgs)
      const structure = projectionBesideStreamedText(msgs)
      const mem =
        prior?.structure === structure
          ? prior
          : {
              structure,
              turnKeys: nativeChatRowsInDrawOrder(
                nativeChatTurnMembership(structure, null).turnKeys,
                order
              ),
              drawOrder: order
            }
      const joined = withJoinedRestartRows({
        messages: nativeChatRevisedRowsInDrawOrder(msgs, mem.drawOrder),
        turnKeys: mem.turnKeys
      })
      return { mem, joined }
    }
    const order = (n: number) => Array.from({ length: n }, (_, i) => (i < 2 ? 1 - i : i))
    for (const size of [300, 3000]) {
      let checks = 0
      const mk = (i: number, text: string, role: 'user' | 'assistant', track = false) => {
        const row: NativeChatMessage = {
          id: `m-${i}`,
          role,
          blocks: [{ type: 'text', text }],
          timestamp: i,
          source: 'transcript'
        }
        return track
          ? Object.defineProperty(row, 'role', {
              enumerable: true,
              get: () => ((checks += 1), role)
            })
          : row
      }
      const base = Array.from({ length: size }, (_, i) =>
        mk(i, `m ${i}`, i % 2 === 0 && i < size - 1 ? 'user' : 'assistant', i < size - 1)
      )
      const p1 = projectMobileNativeChatMessages(base, 'claude')
      const tr = (
        streaming: string,
        prior?: ReturnType<typeof projectMobileNativeChatTransientData>
      ) => projectMobileNativeChatTransientData({ folded: p1.rows, streaming, pending: [] }, prior)
      const t1 = tr('s1')
      const bOrder = order(t1.data.length)
      const r1 = run(t1.data, bOrder)
      checks = 0
      expect(
        run(tr('s2', t1).data, bOrder, r1.mem).joined.messages.at(-1)?.blocks[0]
      ).toMatchObject({ text: 's2' })
      expect(checks).toBe(0)
      const sOrder = order(p1.rows.length)
      const s1 = run(p1.rows, sOrder)
      const edited = base.with(-1, mk(size - 1, 'tail 2', 'assistant'))
      const p2 = projectMobileNativeChatMessages(edited, 'claude', p1)
      checks = 0
      const s2 = run(p2.rows, sOrder, s1.mem)
      expect(checks).toBe(0)
      expect(s2.joined.messages[size - 1]).toBe(p2.rows[size - 1])
      const withStop = edited.with(-1, {
        ...edited[size - 1]!,
        role: 'system',
        blocks: [joinedStop('quit')]
      })
      const pStop = projectMobileNativeChatMessages(withStop, 'claude', p2)
      expect(run(pStop.rows, sOrder, s2.mem).mem.structure).not.toBe(s2.mem.structure)
      const img: Record<string, string[]> = { 'm-0': ['data:image/png;base64,AA=='] }
      const img2: Record<string, string[]> = { 'm-0': ['data:image/png;base64,BB=='] }
      const noImg: Record<string, string[]> = {}
      const [pA, pB] = [
        { id: 'p-1', text: 'first', sentAt: 4000 },
        { id: 'p-2', text: 'second', sentAt: 4000 }
      ]
      const wrap = (
        folded: NativeChatMessage[],
        extra: { pending: (typeof pA)[]; imagePreviewsByMessageId?: Record<string, string[]> },
        prior?: ReturnType<typeof projectMobileNativeChatTransientData>
      ) => projectMobileNativeChatTransientData({ folded, streaming: null, ...extra }, prior)
      for (const extra of [
        { imagePreviewsByMessageId: img, pending: [] },
        { pending: [pA, pB] },
        { imagePreviewsByMessageId: img, pending: [pA] }
      ]) {
        const w1 = wrap(p1.rows, extra)
        const wOrder = order(w1.data.length)
        const wr1 = run(w1.data, wOrder)
        const w2 = wrap(p2.rows, extra, w1)
        checks = 0
        const wr2 = run(w2.data, wOrder, wr1.mem)
        expect(checks).toBe(0)
        expect(wr2.mem.structure).toBe(wr1.mem.structure)
        expect(wr2.joined.messages[size - 1]?.blocks[0]).toMatchObject({ text: 'tail 2' })
        expect(run(wrap(pStop.rows, extra, w2).data, wOrder, wr2.mem).mem.structure).not.toBe(
          wr2.mem.structure
        )
        const invalid = extra.imagePreviewsByMessageId
          ? [
              { ...extra, imagePreviewsByMessageId: img2 },
              { ...extra, imagePreviewsByMessageId: noImg }
            ]
          : [{ pending: [{ ...pA, text: 'edited' }, pB] }, { pending: [pB, pA] }]
        for (const changed of invalid) {
          expect(run(wrap(p2.rows, changed, w1).data, wOrder, wr1.mem).mem.structure).not.toBe(
            wr1.mem.structure
          )
        }
      }
    }
  })
})
