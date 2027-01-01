import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { loadAllRpcMethods } from '../methods/rpc-method-registry'
import { usesNoBot } from './bot-use-commands'
import { callOffMoveOfUsedBot } from './bot-use-during-move'
import { canNameBot } from './bot-use-names'

const chats = vi.hoisted(() => new Map<string, string>())
vi.mock(
  '../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (original) => ({
    ...(await original<object>()),
    getStructuredAgentSessionHost: () => ({
      deps: {
        store: {
          getConversation: (sessionId: string) => {
            const workspaceId = chats.get(sessionId)
            return workspaceId ? { sessionId, location: { workspaceId } } : null
          }
        }
      }
    })
  })
)

let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-bot-use-'))
  installFakeAppEnvironment({ getPath: () => root })
})
afterAll(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

/** They name nothing that the door can look up, so each calls off the move of every bot, unless a bot runs
 *  it from its own chat. */
const ALWAYS_A_USE = [
  'agent.send',
  'aiVault.setSearchEnabled',
  'bots.access.decide',
  'bots.composio.checkLimit',
  'bots.composio.key',
  'bots.composio.removeKey',
  'bots.connect.cancel',
  'bots.connect.redeem',
  'bots.connect.start',
  'bots.connector.offer',
  'bots.createOffer',
  'bots.discord.disconnect',
  'bots.discord.install',
  'bots.discord.join',
  'bots.discord.unlink',
  'bots.github.unlink',
  'bots.import.done',
  'bots.lark.checkApproval',
  'bots.lark.completePairing',
  'bots.lark.exportDiagnostics',
  'bots.slack.forgetGrant',
  'bots.slack.saveGrant',
  'bots.suggest',
  'bots.teams.linkMe',
  'bots.telegram.cancelPairing',
  'bots.telegram.checkPrivacy',
  'bots.telegram.clearWebhookAndConnect',
  'bots.telegram.exportDiagnostics',
  'bots.telegram.pollPairing',
  'bots.telegram.retry',
  'bots.templates.suggest',
  'bots.tools.signIn.cancel',
  'bots.tools.signIn.finish',
  'bots.work.forget',
  'files.saveChunk',
  'files.saveCommit',
  'files.uploadCommit',
  'pairedServerAsks.decide',
  'pairedServerAsks.setServerAccess',
  'skills.executeBundledOrca',
  'workspaceCleanup.deleteOldOrcaChats'
]

// A command that is missed here runs on a bot that another computer already has, and is lost.
it('knows of every command of the app whether it can use a bot', async () => {
  const keysOf = (schema: unknown): string[] => {
    const keys = new Set<string>()
    const walk = (value: unknown): void => {
      if (value && typeof value === 'object') {
        if ('properties' in value && value.properties && typeof value.properties === 'object') {
          Object.keys(value.properties).forEach((key) => keys.add(key))
        }
        Object.values(value).forEach(walk)
      }
    }
    if (schema instanceof z.ZodType) {
      walk(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }))
    }
    return [...keys]
  }
  const missed = (await loadAllRpcMethods())
    .filter(({ name, params }) => !usesNoBot(name) && !canNameBot(name, keysOf(params)))
    .map(({ name }) => name)
  expect(missed.toSorted()).toEqual(ALWAYS_A_USE.toSorted())
})

async function twoBots() {
  const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
  const runtime = new OrcaRuntimeService(store)
  const { records } = runtime.parts.bots
  const scout = await records.create({ name: 'Scout', agent: 'claude' })
  const piper = await records.create({ name: 'Piper', agent: 'claude' })
  const automationOf = (botId: string) =>
    store.createAutomation({
      name: 'Each morning',
      prompt: 'Look',
      agentId: 'claude',
      bot: { botId, runsIn: 'new', resultsTo: 'none' },
      projectId: '',
      workspaceMode: 'existing',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    })
  const homeOf = ({ folderWorkspaceId }: { folderWorkspaceId: string }) =>
    `folder:${folderWorkspaceId}`
  chats.set('scouts', homeOf(scout))
  chats.set('pipers', homeOf(piper))
  chats.set('somebodys', 'repo::/projects/acme')
  store.parts.bots.saveBotOfferRow('botDeparture', scout.id, {
    state: 'locked',
    move: {
      moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
      botId: scout.id,
      installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
      targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
    }
  })
  const free = vi.spyOn(records.departures, 'free').mockResolvedValue()
  /** Whether the command called Scout's move off. */
  const uses = async (method: string, params: unknown = {}) => {
    free.mockClear()
    await callOffMoveOfUsedBot({ runtime }, method, params)
    return free.mock.calls.length > 0
  }
  return { store, runtime, scout, piper, automationOf, homeOf, uses }
}

it('calls a move off unless a command surely is about other bots and chats', async () => {
  const { store, runtime, scout, piper, automationOf, homeOf, uses } = await twoBots()
  const [hers, his] = [automationOf(scout.id), automationOf(piper.id)]
  const scoutsHome = runtime.parts.host
    .requireStore()
    .getFolderWorkspaces()
    .find(({ id }) => id === scout.folderWorkspaceId)!.folderPath

  for (const [method, params] of [
    ['bots.madeTomorrow', {}],
    ['bots.update', { botId: scout.id }],
    ['bots.update', { botId: 'nobody' }],
    ['bots.madeTomorrow', { botId: piper.id, source: scout.id }],
    ['bots.chat.open', { botId: scout.id }],
    ['agentSession.create', { worktree: 'branch:main' }],
    ['bots.chats.close', { bot: 'scout' }],
    ['bots.groups.create', { botIds: [piper.id, scout.id] }],
    ['bots.groups.send', { groupId: 'not loaded' }],
    ['bots.items.reassign', { callerSessionId: 'pipers', to: 'bot:Scout' }],
    ['bots.items.owner.reassign', { botId: piper.id, assignee: { kind: 'bot', botId: scout.id } }],
    // A worker can work for any bot.
    ['bots.items.add', { callerSessionId: 'somebodys', title: 'Look' }],
    ['agentSession.send', { envelope: { sessionId: 'scouts' } }],
    ['agentSession.send', { envelope: { sessionId: 'unknown' } }],
    [
      'agentSession.ensure',
      { envelope: { sessionId: 'new' }, location: { workspaceId: homeOf(scout) } }
    ],
    ['agentSession.create', { envelope: { sessionId: 'new' }, worktree: `path:${scoutsHome}` }],
    ['automation.rerun', { automationId: hers.id, runId: 'r' }],
    ['automation.update', { id: his.id, updates: { bot: { botId: scout.id } } }],
    ['automation.runNow', { id: 'unknown' }],
    ['webhooks.pause', { hookId: 'unknown' }],
    ['settings.mutateNativeChatSessionOptions', { type: 'apply-picks', sessionId: 'scouts' }],
    ['files.write', { worktree: `id:${homeOf(scout)}`, relativePath: 'SOUL.md' }]
  ] as const) {
    expect([method, params, await uses(method, params)]).toEqual([method, params, true])
  }

  // What a busy computer does meanwhile.
  for (const [method, params] of [
    ['bots.list', {}],
    ['bots.chats.seen', { sessionIds: ['scouts'] }],
    ['terminal.send', { terminal: 't', text: 'ls' }],
    ['orchestration.taskUpdate', { id: 'task', callerTerminalHandle: 'terminal' }],
    ['agentSession.mcp', { sessionId: 'scouts', operation: { action: 'status' } }],
    ['bots.update', { botId: piper.id }],
    ['bots.suggest', { callerSessionId: 'pipers', title: 'Tidy up' }],
    ['bots.items.add', { callerSessionId: 'pipers', title: 'Look' }],
    ['connector.reply', { sessionId: 'pipers', text: 'Done' }],
    ['agentSession.send', { envelope: { sessionId: 'somebodys' } }],
    [
      'agentSession.create',
      { envelope: { sessionId: 'new' }, worktree: 'id:repo::/projects/acme' }
    ],
    ['agentSession.create', { envelope: { sessionId: 'new' }, worktree: `id:${homeOf(piper)}` }],
    [
      'agent.launch',
      { sessionId: 'new', target: { kind: 'create-worktree', create: { repo: 'r' } } }
    ],
    ['automation.rerun', { automationId: his.id, runId: 'r' }],
    ['files.write', { worktree: 'path:/projects/acme', relativePath: 'README.md' }]
  ] as const) {
    expect([method, params, await uses(method, params)]).toEqual([method, params, false])
  }

  // The app's own editor saves without a command.
  const free = vi.mocked(runtime.parts.bots.records.departures.free)
  await runtime.parts.workspaces.beforeEditorSave(join(root, 'README.md'))
  expect(free).not.toHaveBeenCalled()
  await runtime.parts.workspaces.beforeEditorSave(join(scoutsHome, 'SOUL.md'))
  expect(free).toHaveBeenCalledWith(scout.id, 'editor save')

  // An open window asks for the Home Chat; it is made or repaired only where something is missing.
  store.saveBot({ ...scout, chatSessionId: 'scouts', chatAgent: undefined })
  expect(await uses('bots.chat.open', { botId: scout.id })).toBe(true)
  store.saveBot({ ...scout, chatSessionId: 'scouts', chatAgent: 'claude' })
  expect(await uses('bots.chat.open', { botId: scout.id })).toBe(false)
  store.saveBot({ ...scout, chatSessionId: 'dangling', chatAgent: 'claude' })
  expect(await uses('bots.chat.open', { botId: scout.id })).toBe(true)

  // Without a move there is nothing to wait for, so every command keeps its order.
  store.parts.bots.saveBotOfferRow('botDeparture', scout.id, undefined)
  expect(callOffMoveOfUsedBot({ runtime }, 'bots.update', { botId: scout.id })).toBeUndefined()
})
