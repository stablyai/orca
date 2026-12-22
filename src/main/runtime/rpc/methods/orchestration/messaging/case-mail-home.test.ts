import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { BOT_CASE_MAIL_ENABLE_METHOD } from '../../bots-case-mail-enable'
import {
  recordPeerQuestionOut,
  settlePeerQuestionsOut
} from '../../../../orchestration/federation/peer-mail/peer-questions-out'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow, RunRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import type { BotAccountShare } from '../../../../../../shared/bots/bot-team-shares'
import type { Bot } from '../../../../../../shared/bot-types'
import { assertPeerMailNotHome, isCaseMailHome, isPeerMailSender } from './case-mail-home'
import { caseMailOf } from './case-mail'
import type { ActingSender } from './bot-recipient'
import { sendClientAsk } from './client-ask-send'
import { sendPeerMail } from './peer-mail-send'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'

const OWNER_HOME = 'home0001'
const TEAMMATE_HOME = 'team0001'
const CLEARED_ROOT = 'root0001'
const OTHER_CHAT = 'other001'

type FakeRecord = {
  sessionId: string
  location?: { workspaceId: string }
  conversationCommand?: {
    command: 'clear'
    phase: 'committed'
    replacementSessionId: string
  }
}

function installLineage(records: FakeRecord[]): void {
  const lineage = {}
  const store = {
    getConversation: (id: string) => records.find((record) => record.sessionId === id) ?? null,
    listConversations: () => records,
    getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
    lineageRevision: () => lineage,
    latestClearedFrom: (id: string) =>
      records.find((record) => record.conversationCommand?.replacementSessionId === id)
        ?.sessionId ?? null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only uses these lineage store reads.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as Parameters<
    typeof setStructuredAgentSessionHost
  >[0])
}

function fakeRuntime(bots: Bot[], db: OrchestrationDb): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the roster and orchestration store are read.
  return {
    bots: { list: () => bots },
    getOrchestrationDb: () => db
  } as unknown as OrcaRuntimeService
}

function fakeDb(runs: RunRow[], strict: boolean, dispatch?: DispatchContextRow): OrchestrationDb {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the only store methods this fixture exercises.
  return {
    getRun: (id: string) => runs.find((run) => run.id === id) ?? null,
    isCaseMailStrict: () => strict,
    getCaseBinding: () => undefined,
    getActiveDispatchForIdentity: () => dispatch
  } as unknown as OrchestrationDb
}

function homeBot(): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account share's active Home fields are read by this fixture.
  const share = {
    kind: 'account',
    shareId: 'share1',
    accountId: 'account1',
    email: 'teammate@example.com',
    addedAt: 1,
    homeSessionId: TEAMMATE_HOME
  } as BotAccountShare
  return makeTestBot({ chatSessionId: OWNER_HOME, shares: [share] })
}

describe('case mail Home guard', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  function setup(strict = true) {
    installLineage([
      { sessionId: OWNER_HOME, location: { workspaceId: 'folder:w1' } },
      {
        sessionId: CLEARED_ROOT,
        conversationCommand: {
          command: 'clear',
          phase: 'committed',
          replacementSessionId: OWNER_HOME
        }
      }
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only Run coordinator identity and its generation are read.
    const run = {
      id: 'run1',
      coordinator_orca_session_id: OWNER_HOME,
      coordinator_orca_session_id_generation: 0,
      consumer_generation: 0
    } as unknown as RunRow
    const db = fakeDb([run], strict)
    return { runtime: fakeRuntime([homeBot()], db), db }
  }

  it('keeps strict mode off while a paired answer is owed to Home, not to a side chat', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-case-mode-'))
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    try {
      const { conversation_id: conversationId } = db.openHomePeerMailConversation({
        environmentId: 'paired',
        peerFingerprint: 'pair',
        localParty: `orca_session_id:${OWNER_HOME}`,
        localPaneKey: null
      })
      const question = { conversationId, environmentId: 'paired', peerFingerprint: 'pair' }
      recordPeerQuestionOut(db, {
        ...question,
        messageId: 'home-question',
        asker: `orca_session_id:${OWNER_HOME}`
      })
      recordPeerQuestionOut(db, {
        ...question,
        messageId: 'side-question',
        asker: `orca_session_id:${OTHER_CHAT}`
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission only uses the local person and the runtime's roster and store.
      const ctx = {
        caller: { kind: 'desktop' },
        runtime: fakeRuntime([homeBot()], db)
      } as RpcContext
      const enable = () => BOT_CASE_MAIL_ENABLE_METHOD.handler(undefined, ctx)
      expect(enable).toThrow(/home-question/)
      expect(db.isCaseMailStrict()).toBe(false)
      settlePeerQuestionsOut(db, conversationId, { replyTo: 'home-question', threadId: null })
      expect(enable()).toEqual({ enabled: true })
    } finally {
      db.close()
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('requires authorization for the exact case, recipient and action', async () => {
    const pm = homeBot()
    const qa = makeTestBot({ id: 'qa-id', name: 'QA' })
    const uid = 'case-uid'
    const actionId = 'assign-qa'
    const direct = `Dispatch case ${uid} to ${qa.id} as ${actionId}`
    const choice = `Dispatch ${actionId} to ${qa.id}`
    const approved = {
      id: 3,
      actor: { kind: 'owner' },
      kind: 'commented',
      data: { text: choice, answers: '[]' }
    }
    const events = vi.fn().mockResolvedValue([approved])
    const runtime = fakeRuntime([pm, qa], fakeDb([], true))
    Object.assign(runtime, {
      botItems: { store: () => ({ get: async () => ({ uid, ownerBotId: pm.id }), events }) }
    })
    const turn: ActingSender['turn'] = {
      request: direct,
      rootItemId: 'turn-marker',
      typedByOwner: true,
      askers: [{ kind: 'owner' }],
      askedBy: [{ kind: 'owner' }],
      requestIds: [],
      actingOnRequestId: null,
      wokenAt: null
    }
    const dispatch = (changes: Partial<ActingSender['turn']> = {}, caseApproval?: string) =>
      caseMailOf(
        runtime,
        { sessionId: OWNER_HOME, bot: pm, conversation: null, turn: { ...turn, ...changes } },
        {
          caseId: uid,
          actionId,
          caseApproval,
          type: 'handoff',
          subject: 'Synthetic review',
          body: 'Fixture only'
        },
        `bot:${qa.id}`,
        qa,
        false
      )
    const authorized = { caseId: uid, actionId, fromBotId: pm.id }
    await expect(dispatch()).resolves.toEqual(authorized)
    await expect(dispatch({ request: `Please create a card only\n${direct}` })).rejects.toThrow(
      'explicit owner dispatch'
    )
    await expect(dispatch({ typedByOwner: undefined })).rejects.toThrow('explicit owner dispatch')
    await expect(dispatch({ readBack: true })).rejects.toThrow('explicit owner dispatch')
    await expect(dispatch({ request: null }, 'e3')).resolves.toEqual(authorized)
    for (const wrong of [
      { ...approved, id: 4 },
      { ...approved, actor: { kind: 'bot' } },
      { ...approved, data: { ...approved.data, text: 'Approve some other work' } }
    ]) {
      events.mockResolvedValueOnce([wrong])
      await expect(dispatch({ request: null }, 'e3')).rejects.toThrow('explicit owner dispatch')
    }
  })

  it('refuses starting paired mail that would strand the reply in a Home Chat', async () => {
    const { runtime } = setup()
    if (!isOrcaSessionId(OWNER_HOME)) {
      throw new Error('Fixture needs an Orca session ID')
    }
    const args = {
      runtime,
      orchestrationCaller: {
        workspaceId: 'folder:w1',
        address: `orca_session_id:${OWNER_HOME}`,
        sessionId: OWNER_HOME,
        orcaSessionId: OWNER_HOME,
        paneKey: null,
        terminalHandle: null
      },
      attestedCaller: undefined,
      orchestrationMutation: undefined,
      recordMutationReceipt: undefined
    }
    const question = { to: 'bot:QA', type: 'question', subject: 'Fixture question' } as const
    const refused = { code: 'bot_home_mail_refused', data: { effectsApplied: false } }
    await expect(
      sendPeerMail({ ...args, params: { ...question, on: 'paired-server' } })
    ).rejects.toMatchObject(refused)
    await expect(
      sendClientAsk({ ...args, params: { ...question, onClient: 'paired-desktop' } })
    ).rejects.toMatchObject(refused)
  })

  it('names the owner Home, an account Home, their /clear roots and a Run alias for one', () => {
    const { runtime } = setup()
    expect(isCaseMailHome(runtime, 'bot:Reviewer')).toBe(true)
    expect(isCaseMailHome(runtime, `orca_session_id:${OWNER_HOME}`)).toBe(true)
    expect(isCaseMailHome(runtime, `orca_session_id:${TEAMMATE_HOME}`)).toBe(true)
    expect(isCaseMailHome(runtime, `orca_session_id:${CLEARED_ROOT}`)).toBe(true)
    expect(isCaseMailHome(runtime, 'run:run1')).toBe(true)
    expect(isCaseMailHome(runtime, `orca_session_id:${OTHER_CHAT}`)).toBe(false)
    expect(isCaseMailHome(runtime, 'bot:Nobody')).toBe(false)
  })

  it('calls a bot sending to another Home peer mail, but not its own Home or worker creator', () => {
    setup()
    const other = makeTestBot({
      id: 'bot-2',
      name: 'Other',
      folderWorkspaceId: 'w2',
      chatSessionId: 'home0002'
    })
    const withOther = fakeRuntime([homeBot(), other], fakeDb([], true))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture's exact session string is also its inspected sender identity.
    const sender = {
      address: OWNER_HOME,
      paneKey: null,
      orcaSessionId: OWNER_HOME
    } as Parameters<typeof isPeerMailSender>[2]
    expect(isPeerMailSender(withOther, fakeDb([], true), sender, 'orca_session_id:home0002')).toBe(
      true
    )
    expect(
      isPeerMailSender(withOther, fakeDb([], true), sender, `orca_session_id:${OWNER_HOME}`)
    ).toBe(false)
    expect(
      isPeerMailSender(withOther, fakeDb([], true), sender, `orca_session_id:${OWNER_HOME}`, true)
    ).toBe(true)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only creator and Run fields are read for this sender.
    const dispatch = {
      id: 'dispatch1',
      run_id: 'run2',
      creator_orca_session_id: OWNER_HOME
    } as unknown as DispatchContextRow
    const workerDb = fakeDb([], true, dispatch)
    expect(isPeerMailSender(withOther, workerDb, sender, 'run:run2')).toBe(false)
    expect(isPeerMailSender(withOther, workerDb, sender, 'orca_session_id:home0002')).toBe(true)
  })

  it('refuses only peer mail to Home, and only under strict case mail', () => {
    const { runtime, db } = setup()
    expect(() => assertPeerMailNotHome(runtime, `orca_session_id:${OWNER_HOME}`, true, db)).toThrow(
      OrchestrationError
    )
    expect(() =>
      assertPeerMailNotHome(runtime, `orca_session_id:${OWNER_HOME}`, false, db)
    ).not.toThrow()
    expect(() =>
      assertPeerMailNotHome(runtime, `orca_session_id:${OTHER_CHAT}`, true, db)
    ).not.toThrow()

    const lax = fakeDb([], false)
    expect(() =>
      assertPeerMailNotHome(
        fakeRuntime([homeBot()], lax),
        `orca_session_id:${OWNER_HOME}`,
        true,
        lax
      )
    ).not.toThrow()
  })
})
