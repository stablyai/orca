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
import { isTextBlock } from '#shared/native-chat/native-chat-types'
import { translate, type Translate } from '../../../../i18n/mobile-i18n'
import { noticeWords } from './native-chat-notice-line-text'

const names = { hostName: 'MacBook Pro', agentName: 'Claude' }

function read(
  text: string,
  failure: AgentSessionFailureFact,
  { messageNotSent = false, agentName = 'Claude', t = translate as Translate } = {}
) {
  return noticeWords({ type: 'text', text, failure }, { ...names, agentName }, messageNotSent, t)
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
      `${EXIT}\n(code 1)\nboom`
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
      STORAGE
    ],
    [
      'a refused permission',
      "Claude couldn't start. Orca wasn't allowed to run a program or use a folder on the computer running this chat. Check the permissions there, then send your message again.",
      { kind: 'startFailed', startProblem: { reason: 'notAllowed' } },
      "Claude couldn't start. Check Orca's permissions on MacBook Pro.",
      "Claude couldn't start. Orca wasn't allowed to run a program or use a folder on the computer running this chat. Check the permissions there, then send your message again."
    ],
    [
      'a missing program under /compact',
      "Claude couldn't start. A program it needs wasn't found on the computer running this chat. Run /compact again.",
      { kind: 'startFailed', startProblem: { reason: 'programMissing' } },
      "Claude couldn't start. A program it needs is missing on MacBook Pro. Run /compact again.",
      "Claude couldn't start. A program it needs wasn't found on the computer running this chat. Run /compact again."
    ],
    [
      'an open folder under /clear',
      "Claude couldn't start. The daemon/chat-relay folder in Orca's data folder isn't private. Run /clear again.",
      {
        kind: 'startFailed',
        startProblem: { reason: 'folderNotPrivate', folder: 'daemon/chat-relay' }
      },
      "Claude couldn't start. Other users can open Orca's data folder on MacBook Pro. Run /clear again.",
      "Claude couldn't start. The daemon/chat-relay folder in Orca's data folder isn't private. Run /clear again."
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
    expect(read(earlier, { kind: 'restartFailed', refusal }, { messageNotSent: true })).toEqual({
      text: earlier
    })
    const newer = 'Claude stopped before it finished starting. Update Orca, then send it again.'
    expect(read(newer, { kind: 'providerStartFailed' }, { messageNotSent: true })).toEqual({
      text: newer
    })
  })
})

describe('what a phone says about the message above a failed start', () => {
  function words(
    over: Partial<AgentJournalSubmission>,
    body: object = {},
    [text, failure]: [string, AgentSessionFailureFact] = [EXIT, { kind: 'providerStartFailed' }]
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
    return projectStructuredAgentSessionMessages(items, [], [submission])
      .filter((message) => message.role === 'system')
      .map(
        ({ blocks, answersUnsent }) =>
          noticeWords(blocks.find(isTextBlock)!, names, answersUnsent, translate).text
      )
  }

  it("claims nothing for an unknown delivery, Orca's own restart message or a command", () => {
    const plain = ["Claude couldn't start. Send your message to try again."]
    expect(words({})).toEqual(["Claude couldn't start. Your message wasn't sent. Send it again."])
    expect(words({ dispatchState: 'unknown' })).toEqual(plain)
    expect(words({ origin: 'host' }, { origin: 'restart-continuation' })).toEqual(plain)
    const stopped: [string, AgentSessionFailureFact] = [HOST_STOP, { kind: 'hostStopped' }]
    for (const command of ['compact', 'clear']) {
      expect(words({}, { command }, stopped)).toEqual(["Claude couldn't start. It took too long."])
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
