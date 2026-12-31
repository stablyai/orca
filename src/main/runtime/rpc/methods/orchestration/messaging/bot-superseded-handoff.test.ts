import { afterEach, beforeEach, expect, it } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '#shared/bot-types'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { settleBotRequestTurn } from './bot-request-outcome'

const HOME = testOrcaSessionId('8c6a3b5e-5a0e-4f4a-9f57-2b5f67f8e201')
const OTHER = testOrcaSessionId('8c6a3b5e-5a0e-4f4a-9f57-2b5f67f8e202')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the settlement path reads only these fields.
const bot = {
  id: 'helper',
  name: 'Helper',
  folderWorkspaceId: 'home',
  chatSessionId: HOME
} as unknown as Bot

let db: OrchestrationDb
let runtime: OrcaRuntimeService
let reads: {
  turnAttribution: (turnId: string) => Promise<{ messages: never[] }>
  input: (request: { reads: { kind: string }[] }) => Promise<{ results: unknown[] }>
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  reads = {
    turnAttribution: async () => ({ messages: [] }),
    input: async ({ reads: requests }) => ({
      results: requests.map(({ kind }) =>
        kind === 'newest-turn'
          ? { kind, turn: { turnId: 'T2', state: 'completed' } }
          : kind === 'pending-submissions'
            ? { kind, submissions: [] }
            : { kind, answer: undefined }
      )
    })
  }
  const host = {
    deps: {
      store: {
        listRecords: () => [],
        getRecord: () => undefined,
        listConversations: () => [],
        getConversation: () => ({
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('home') }
        })
      }
    },
    journalReads: async () => reads
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies only the host reads used for settlement.
  setStructuredAgentSessionHost(host as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime for the settlement path.
  runtime = {
    parts: {
      bots: { records: { list: () => [bot] } },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      mail: { notifyMessageArrived: () => {} },
      records: { getLiveTerminalPaneKey: () => null }
    }
  } as unknown as OrcaRuntimeService
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
})

function handoff(id: string, to: OrcaSessionId, extra: Record<string, unknown> = {}): string {
  db.botRequests.admitBotRequest({
    rootKey: id,
    fromBotId: 'asker',
    toBotId: bot.id,
    purpose: 'handoff',
    depth: 1,
    record: JSON.stringify({
      fromBotId: 'asker',
      fromBotName: 'Asker',
      toBotId: bot.id,
      toBotName: bot.name,
      purpose: 'handoff',
      depth: 1,
      askers: [],
      request: null,
      conversation: null,
      ...extra
    }),
    message: {
      id,
      from: 'run:asker',
      to: formatOrcaSessionAddress(to),
      subject: `Subject of ${id}`,
      type: 'handoff'
    }
  })
  return id
}

function markRead(id: string, sessionId: OrcaSessionId): void {
  db.inbox.markAsReadAndDelivered([id], { kind: 'session', sessionId })
}

it('settles a read handoff left open by a superseded turn on the next idle turn end', async () => {
  const superseded = handoff('msg_old', HOME)
  markRead(superseded, HOME)
  const unread = handoff('msg_unread', HOME)
  const elsewhere = handoff('msg_elsewhere', OTHER)
  markRead(elsewhere, OTHER)
  const chained = handoff('msg_chained', HOME, { answersRequest: 'msg_parent' })
  markRead(chained, HOME)

  await settleBotRequestTurn(runtime, HOME, 'T2', { outcome: 'success' })

  expect(db.botRequestOutcomes.getBotRequestOutcome(superseded)).toBe('unanswered')
  expect(db.botRequestOutcomes.getBotRequestOutcome(unread)).toBeNull()
  expect(db.botRequestOutcomes.getBotRequestOutcome(elsewhere)).toBeNull()
  expect(db.botRequestOutcomes.getBotRequestOutcome(chained)).toBeNull()
  expect(
    db.botRequestOutcomes.listOpenBotHandoffs(bot.id).map(({ message }) => message.id)
  ).toEqual(expect.arrayContaining([unread, chained]))
})

it('stamps the end of an answered handoff superseded before its turn end', async () => {
  const answered = handoff('msg_answered', HOME)
  markRead(answered, HOME)
  db.botRequestOutcomes.recordBotAnswer(answered)

  await settleBotRequestTurn(runtime, HOME, 'T2', { outcome: 'success' })

  expect(db.botRequestOutcomes.getBotRequestOutcomeEnd(answered)).toMatchObject({
    outcome: 'answered'
  })
  expect(db.botRequestOutcomes.getBotRequestOutcomeEnd(answered)?.endedAt).not.toBeNull()
})
