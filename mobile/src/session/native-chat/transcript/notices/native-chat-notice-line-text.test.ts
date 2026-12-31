import { createInstance } from 'i18next'
import { describe, expect, it } from 'vitest'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  isStructuredAgentSessionStartFailureRow,
  structuredAgentSessionStartFailureRowIdentity
} from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { stripNoiseMessages } from '#shared/native-chat/transcript/messages/native-chat-noise'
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
      "Claude couldn't start. Something it needs is missing on MacBook Pro. Run /compact again.",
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
        turnScope: { kind: 'thread' },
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
      unsentHostUpdates: new Set(),
      agentName: names.agentName
    } as unknown as MobileNativeChatRowLookups
    const rows = projectStructuredAgentSessionMessages(items, [], [submission]).map(
      (message, index) => resolveMobileNativeChatRowProps(index, message, lookups)
    )
    drawnLine = rows.find(({ message }) => message.unsent)?.unsentNotice
    return rows
      .filter(({ message }) => message.role === 'system')
      .map(({ message, unsentMessage }) => {
        const block = message.blocks.find(isTextBlock)!
        const { text, details } = noticeWords(block, names, unsentMessage, translate)
        return { text, details }
      })
  }

  let drawnLine: string | undefined
  const plain = [{ text: "Claude couldn't start. Send your message to try again." }]
  const stopped: [string, AgentSessionFailureFact] = [HOST_STOP, { kind: 'hostStopped' }]

  it('says "not sent" once: on the card alone, else on the red line', () => {
    expect(words({})).toEqual([
      { text: "Claude couldn't start. Your message wasn't sent. Send it again." }
    ])
    expect(drawnLine).toBe('')
    expect(words({}, {}, stopped)).toEqual([
      {
        text: "Claude couldn't start. It took too long, so your message wasn't sent. Send it again.",
        details: HOST_STOP
      }
    ])
    expect(drawnLine).toBe('')
    // A card with its own step says nothing about the message, so the line stays.
    words({}, {}, [STORAGE, { kind: 'startFailed', startProblem: { reason: 'storageFull' } }])
    expect(drawnLine).toBe('Your message was not sent.')
    // Another failure's card is not this message's.
    expect(words({ rejection: { kind: 'hostStopped' } })).toEqual(plain)
    expect(drawnLine).not.toBe('')
  })

  it('drops "send it again" beside Retry, and says when an earlier run is still closing', () => {
    const say = (text: string, failure: AgentSessionFailureFact) =>
      noticeWords({ type: 'text', text, failure }, names, 'unsaid', translate, true).text
    expect(say(EXIT, { kind: 'providerStartFailed' })).toBe(
      "Claude couldn't start. Your message wasn't sent."
    )
    expect(
      say("Couldn't stop Claude from before. Send your message again to try once more.", {
        kind: 'restartFailed',
        refusal: {
          code: 'agent_session_ownership_unknown',
          details: { reason: 'previousExitUnverifiable' }
        }
      })
    ).toBe(
      "Couldn't stop Claude from before. Claude may still be closing. Wait a moment, then retry."
    )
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
    const b = joinedStop('quit', { restartFailure: { kind: 'providerStartFailed' } })
    expect(noticeWords(b, stopView('MacBook Pro'), undefined, t).text).toBe(
      'Antwort unterbrochen. Die App wurde auf MacBook Pro geschlossen.'
    )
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
  it('formats joined stops, collapses same-stop A->B->B continuations, and keeps 0 extra streamed checks', () => {
    const f: AgentSessionFailureFact = {
      kind: 'providerStartFailed',
      detail: { text: '(code 1)\nboom', audience: 'log' }
    }
    const H = 'MacBook Pro'
    const exp =
      "Claude couldn't continue after the restart.\nClaude exited while starting (code 1).\nboom"
    type Txt = Extract<NativeChatMessage['blocks'][number], { type: 'text' }>
    const say = (b: Txt, host: string | null, cont = true) =>
      noticeWords(b, stopView(host, cont), undefined, translate)
    const ri = 'Response interrupted. The app'
    const up = `The app on ${H} restarted for an update while this response was in progress.`
    for (const [c, h, k, text] of [
      ['quit', H, true, `${ri} was closed on ${H}.`],
      ['quit', null, true, `${ri} stopped on the remote server.`],
      ['quit', H, false, `${ri} was closed on ${H}. You can continue in this conversation.`],
      ['crash', H, true, `${ri} restarted on ${H}.`],
      ['update', H, true, up]
    ] as const) {
      const r = say(joinedStop(c, { restartFailure: f }), h, k)
      expect([r.text, r.details, r.startCard]).toEqual([text, exp, true])
    }
    const okTxt = `The app on ${H} stopped while this response was in progress. The agent was asked to continue after the restart.`
    expect(say(joinedStop('quit', { restartContinued: true }), H).text).toBe(okTxt)

    // Same-stop A (auto fail) -> B (manual fail) -> B (manual accept) with distinct fingerprints + client refusals.
    const draw = nativeChatRowsInDrawOrder
    type JI = AgentJournalRenderItem
    const th: JI['turnScope'] = { kind: 'thread' }
    const ts: JI['turnScope'] = { kind: 'turn', turnItemId: 't1' }
    const add = (
      itemId: string,
      sequence: number,
      body: JI['body'],
      turnScope: JI['turnScope'] = th
    ): JI => ({
      itemId,
      sequence,
      observedAt: sequence,
      revision: 1,
      turnScope,
      body
    })
    type Spec = readonly [string, string, ('host' | 'client')?, ('rejected' | 'accepted')?]
    const baseSub = {
      fence: 1,
      providerItemId: null,
      reason: null,
      rejection: f,
      answeredInTurn: null
    }
    const fw = agentSessionFailureWords(f, { agentName: 'Claude', surface: 'row' })
    const chain = (note: boolean, ...specs: readonly Spec[]) => {
      const sb: JI['body'] = { kind: 'status', text: 'stop', orcaStop: { cause: 'quit' } }
      const items = [
        add('t1', 1, { kind: 'turn', turnId: 't1', state: 'interrupted', completedAt: 1 }),
        add('s1', 2, sb, ts)
      ]
      const subs: AgentJournalSubmission[] = []
      let q = 3
      for (const [id, fp, origin = 'host', dispatchState = 'rejected'] of specs) {
        const org = origin === 'host' ? ({ origin: 'restart-continuation' } as const) : {}
        const blocks = [{ type: 'text' as const, text: id }]
        items.push(
          add(agentJournalSubmissionKey(id), q++, { kind: 'message', role: 'user', ...org, blocks })
        )
        const at = { submittedAt: q * 10, resolvedAt: q * 10 + 1, origin, dispatchState }
        subs.push({ ...baseSub, ...at, clientMessageId: id, payloadFingerprint: fp })
        if (dispatchState === 'rejected') {
          const eid = agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(`g${id}`))
          items.push(add(eid, q++, { kind: 'status', ...fw }))
        }
      }
      if (note) {
        items.push(add('n', q, { kind: 'status', text: AGENT_SESSION_RESTART_CONTINUATION_NOTE }))
      }
      const ms = stripNoiseMessages(projectStructuredAgentSessionMessages(items, [], subs))
      const m = nativeChatTurnMembership(ms, { items, submissions: subs })
      const d = { messages: draw(ms, m.drawOrder), turnKeys: draw(m.turnKeys, m.drawOrder) }
      const out = withJoinedRestartRows(d).messages
      const errs = out.filter((x) => isStructuredAgentSessionStartFailureRow(x.id)).length
      return { errs, stop: say(out.find((x) => x.id === 's1')!.blocks.find(isTextBlock)!, H) }
    }
    const r = chain(false, ['a', 'fp-a'], ['b1', 'fp-b'])
    expect([r.errs, r.stop.startCard]).toEqual([0, true])
    expect(r.stop.details).toContain("Claude couldn't continue after the restart.")
    const ok = chain(true, ['a', 'fp-a'], ['b1', 'fp-b'], ['b2', 'fp-b', 'host', 'accepted'])
    expect([ok.errs, ok.stop]).toEqual([0, { text: okTxt }])
    expect(chain(false, ['c1', 'fp-1', 'client'], ['c2', 'fp-2', 'client']).errs).toBe(2)

    const rev = nativeChatRevisedRowsInDrawOrder
    const ord = (n: number) => Array.from({ length: n }, (_, i) => (i < 2 ? 1 - i : i))
    type M = { s: unknown; tk: readonly (string | undefined)[]; o: readonly number[] }
    const run = (msgs: readonly NativeChatMessage[], o: readonly number[], p?: M) => {
      linkMobileStreamedTail(msgs)
      const s = projectionBesideStreamedText(msgs)
      const mem = p?.s === s ? p : { s, tk: draw(nativeChatTurnMembership(s, null).turnKeys, o), o }
      return { mem, j: withJoinedRestartRows({ messages: rev(msgs, mem.o), turnKeys: mem.tk }) }
    }
    const img = { 'm-0': ['data:image/png;base64,AA=='] }
    const img2 = { 'm-0': ['data:image/png;base64,BB=='] }
    const pA = { id: 'p-1', text: 'first', sentAt: 4000 }
    const pB = { id: 'p-2', text: 'second', sentAt: 4000 }
    type Td = ReturnType<typeof projectMobileNativeChatTransientData>
    const td = (folded: NativeChatMessage[], o: object, prior?: Td) =>
      projectMobileNativeChatTransientData({ folded, streaming: null, pending: [], ...o }, prior)
    for (const size of [300, 3000]) {
      let n = 0
      const mk = (i: number, text: string, role: 'user' | 'assistant', track = false) => {
        const m: NativeChatMessage = {
          id: `m-${i}`,
          role,
          blocks: [{ type: 'text', text }],
          timestamp: i,
          source: 'transcript'
        }
        return track
          ? Object.defineProperty(m, 'role', { enumerable: true, get: () => ((n += 1), role) })
          : m
      }
      const base = Array.from({ length: size }, (_, i) =>
        mk(i, `m ${i}`, i % 2 === 0 && i < size - 1 ? 'user' : 'assistant', i < size - 1)
      )
      const p1 = projectMobileNativeChatMessages(base, 'claude')
      const edited = base.with(-1, mk(size - 1, 'tail 2', 'assistant'))
      const p2 = projectMobileNativeChatMessages(edited, 'claude', p1)
      const st = { ...edited[size - 1]!, role: 'system' as const, blocks: [joinedStop('quit')] }
      const pStop = projectMobileNativeChatMessages(edited.with(-1, st), 'claude', p2)
      type Rows = readonly NativeChatMessage[]
      const warm = (a: Rows, b: Rows, idx: number, text: string, stop?: Rows) => {
        const o = ord(a.length)
        const r1 = run(a, o)
        n = 0
        const r2 = run(b, o, r1.mem)
        expect([n, r2.mem.s === r1.mem.s]).toEqual([0, true])
        expect(r2.j.messages[idx]?.blocks[0]).toMatchObject({ text })
        if (stop) {
          expect(run(stop, o, r2.mem).mem.s).not.toBe(r2.mem.s)
        }
        return { o, r1 }
      }
      const t1 = td(p1.rows, { streaming: 's1' })
      warm(t1.data, td(p1.rows, { streaming: 's2' }, t1).data, size, 's2')
      warm(p1.rows, p2.rows, size - 1, 'tail 2', pStop.rows)
      for (const opt of [
        { imagePreviewsByMessageId: img },
        { pending: [pA, pB] },
        { imagePreviewsByMessageId: img, pending: [pA] }
      ]) {
        const w1 = td(p1.rows, opt)
        const w2 = td(p2.rows, opt, w1)
        const { o, r1 } = warm(w1.data, w2.data, size - 1, 'tail 2', td(pStop.rows, opt, w2).data)
        const bad = opt.imagePreviewsByMessageId
          ? [
              { ...opt, imagePreviewsByMessageId: img2 },
              { ...opt, imagePreviewsByMessageId: {} }
            ]
          : [{ pending: [{ ...pA, text: 'edited' }, pB] }, { pending: [pB, pA] }]
        for (const ch of bad) {
          expect(run(td(p2.rows, ch, w1).data, o, r1.mem).mem.s).not.toBe(r1.mem.s)
        }
      }
    }
  })
})
