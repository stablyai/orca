import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { botChatInputsKey, buildBotChatBase, type BotChatInputs } from './bot-chat-tree-base'
import { makeTestBot } from './bot.test-fixture'

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

function makeRun(
  id: string,
  session: Partial<Pick<AutomationRun, 'chatSessionId' | 'terminalPaneKey'>> = {}
): AutomationRun {
  return {
    id,
    automationId: 'auto-1',
    title: 'Run',
    scheduledFor: 1_000,
    status: 'skipped_precheck',
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: null,
    createdAt: 1_000,
    ...session
  }
}

it('keys a bot chat base on the runs that have a chat or a pane, and on no other run', () => {
  const bot = makeTestBot({ id: 'bot-1' })
  const keyOf = (runs: AutomationRun[]): string => {
    const inputs: BotChatInputs = {
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [],
      automationById: new Map(),
      runs
    }
    return botChatInputsKey(inputs)
  }
  const skipped = [makeRun('run-skip-1'), makeRun('run-skip-2')]

  expect(keyOf(skipped)).toBe(keyOf([]))
  expect(keyOf([...skipped, makeRun('run-chat-1', { chatSessionId: 'session-1' })])).not.toBe(
    keyOf([])
  )
  expect(keyOf([...skipped, makeRun('run-pane-1', { terminalPaneKey: 'tab-1:leaf-1' })])).not.toBe(
    keyOf([])
  )
  // A skipped run that later gets a chat must rebuild the base.
  expect(keyOf([makeRun('run-skip-1', { chatSessionId: 'session-1' })])).not.toBe(keyOf(skipped))
})

it('keeps group-room member sessions as side origin even after an automation runs there', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-base-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const bot = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'home-1' })
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const groupMemberId = testOrcaSessionId('bot-group-member-alpha')
  const sideRunId = testOrcaSessionId('side-auto-alpha')
  const recordOf = (sessionId: string) =>
    agentSessionConversationView({
      ...agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId })),
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId,
        workspaceKind: 'folder'
      }
    })
  const records = [recordOf(groupMemberId), recordOf(sideRunId)]
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Automation entry carrying only id and name read by buildBotChatBase.
  const automation = { id: 'auto-1', name: 'Morning Check' } as Automation
  const build = buildBotChatBase(
    { db, backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null } },
    { getRecord: (id) => byId.get(id) ?? null, listRecords: () => records },
    {
      bot,
      workspaceId,
      links: [],
      automationById: new Map([[automation.id, automation]]),
      runs: [
        makeRun('run-group', { chatSessionId: groupMemberId }),
        makeRun('run-side', { chatSessionId: sideRunId })
      ]
    },
    records
  )

  expect(build.chats.get(groupMemberId)?.origin).toBe('side')
  expect(build.chats.get(sideRunId)?.origin).toBe('automation')
})
