import { afterEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow, RunRow } from '../../../../orchestration/db/orchestration-records'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import type { BotAccountShare } from '../../../../../../shared/bots/bot-team-shares'
import type { Bot } from '../../../../../../shared/bot-types'
import { assertPeerMailNotHome, isCaseMailHome, isPeerMailSender } from './case-mail-home'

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
