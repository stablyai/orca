import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { createClaudeCliFlagSupport } from '../../claude/cli-capabilities/claude-cli-flag-support'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SendMessageRequest } from '@a2a-js/sdk'
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client'
import { botA2aStoreForHost, registerBotA2a } from './bot-a2a-services'
import { botA2aLaunchPolicy } from './bot-a2a-launch-policy'
import { runtimeBotChats, startBotSession } from '../chats/bot-chat-session'
import { watchBotTurnEnds } from '../runs/bot-run-turn-watch'
import { BotA2aHandler } from './bot-a2a-handler'
import { botA2aHttp } from './bot-a2a-http'
import { afterEach, expect, it, vi } from 'vitest'
import { botA2aAdapterFixture } from './bot-a2a-adapters.test-fixture'
import { piScriptedChild } from '../../pi/rpc/pi-scripted-child.test-fixture'
import { createPiRpcLaunchResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { hostTestAttachParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { botA2aExecution } from './bot-a2a-runtime'

let rig: Awaited<ReturnType<typeof botA2aAdapterFixture>> | undefined
let db: OrchestrationDb | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
})

// The real SQLite host and HTTP SDK setup need headroom on cold CI workers.
it.skipIf(process.platform === 'win32')(
  'runs a real background Bot session and returns only its own journal reply with restricted attribution',
  async () => {
    const pi = piScriptedChild({ sessionDirectory: join(tmpdir(), randomUUID()) })
    const scriptedPids = new Set<number>()
    pi.holdHandshakes = false
    rig = await botA2aAdapterFixture((directory) => ({
      resolveEnvironment: async () => ({ HOME: directory, PATH: '' }),
      readOnlySession: (id) => (policy.isSession(id) ? 'external-a2a' : null),
      prepareSessionLaunch: (record, _cwd, readOnly) =>
        policy.verifyLaunch!(record.sessionId, bot.id, readOnly === 'external-a2a'),
      resolveSessionInstructions: async (record, _cwd, _skills, _eachStart, readOnly) =>
        readOnly === 'external-a2a'
          ? policy.instructions(bot.id, record.sessionId)
          : 'Ordinary fixture instructions.',
      resolveSessionToolServers: async () => SessionMcpTools.none,
      claudeCliFlags: createClaudeCliFlagSupport({
        probe: async () => '2.1.330',
        keyOf: async () => 'fixture',
        budgetMs: 100,
        now: Date.now
      }),
      readProcessStartTime: async (pid) =>
        scriptedPids.has(pid) ? 1_700_000_000_000 : readProcessStartTimeMs(pid),
      openPiConnection: (launch, handlers) => {
        expect(launch.args).toEqual(
          expect.arrayContaining([
            '--no-tools',
            '--no-mcp',
            '--no-extensions',
            '--no-skills',
            '--no-context-files',
            '--no-prompt-templates',
            '--no-approve',
            '--system-prompt'
          ])
        )
        expect(launch.args).not.toContain('--extension')
        expect(launch.args[launch.args.indexOf('--append-system-prompt') + 1]).toBe('')
        const child = pi.deps.openPiConnection!(launch, handlers)
        if (child.pid !== undefined) {
          scriptedPids.add(child.pid)
        }
        return child
      },
      resolvePiLaunch: async ({ identity, spawnToken }) =>
        createPiRpcLaunchResolver({
          store: rig!.host.deps.store,
          resolveWorkspacePath: async () => directory,
          resolveEnvironment: async () => ({ HOME: directory, PATH: '' }),
          readOnlySession: () => 'external-a2a',
          resolveInstructions: async () => 'Review client supplied code.',
          resolveToolServers: async () => SessionMcpTools.none,
          resolveCommand: () => '/fixture/pi',
          probeVersion: async () => ({ version: '1.8.0' }),
          dataDirectory: directory,
          extensionPolicy: () => ({ managed: true, rosterFallback: true }),
          ensureBackgroundWorkBridge: async () => {
            throw new Error('External launch loaded extensions')
          }
        })(identity, spawnToken)
    }))
    db = new OrchestrationDb(':memory:')
    const current = rig
    setStructuredAgentSessionHost(current.host)
    const bot = {
      id: 'fixture-bot',
      name: 'Fixture Bot',
      agent: 'claude',
      folderWorkspaceId: 'fixture-folder',
      paused: false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Bot execution path only reads these runtime seams; the host and journal are real.
    const runtime = {
      parts: {
        bots: { records: { list: () => [bot] } },
        orchestration: {
          getOrchestrationDb: () => db,
          getExistingOrchestrationDbForReceipts: () => db
        },
        host: {
          store: {
            getProfileStorageDirectory: () => current.directory,
            getBotsIncludingPending: () => [bot]
          },
          requireStore: () => ({ getSettings: () => getDefaultSettings(current.directory) })
        },
        chatHost: {
          ensureStructuredAgentSessionHost: async () => {},
          resolveStructuredAgentSessionCreateIntent: async ({
            envelope
          }: {
            envelope: NonNullable<Parameters<typeof hostTestAttachParams>[1]>['envelope']
          }) =>
            hostTestAttachParams(null, {
              envelope,
              provider: bot.agent,
              agent: bot.agent,
              providerHandle: undefined,
              location: {
                executionHostId: 'local',
                wslDistro: null,
                workspaceId: 'folder:fixture-folder',
                workspaceKind: 'folder'
              },
              accountHome: {
                variable: bot.agent === 'pi' ? 'PI_CODING_AGENT_DIR' : 'CLAUDE_CONFIG_DIR',
                path: current.directory
              }
            })
        }
      }
    } as unknown as OrcaRuntimeService
    registerBotA2a(runtime, current.directory, () => true)
    const policy = botA2aLaunchPolicy(runtime, (id) =>
      db?.botConversationActsFor.getBotConversationActsFor(id)
    )
    const store = (await botA2aStoreForHost(runtime))!
    const service = new BotA2aHandler(
      store,
      () => true,
      botA2aExecution(runtime),
      () => bot.agent
    )
    const server = createServer((request, response) =>
      botA2aHttp(service, () => bot.name)(request, response)
    )
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('No listener')
      }
      const origin = `http://127.0.0.1:${address.port}`
      const publication = await store.publish(
        bot.id,
        origin,
        'Review code diffs supplied in the conversation.'
      )
      const key = await store.createClient(bot.id, 'Fixture reviewer')
      const factory = new ClientFactory({
        transports: [
          new JsonRpcTransportFactory({
            fetchImpl: (input, init) => {
              const headers = new Headers(init?.headers)
              headers.set('Authorization', `Bearer ${key.token}`)
              return fetch(input, { ...init, headers })
            }
          })
        ]
      })
      const discovery = `${origin}/a2a/${bot.id}/.well-known/agent-card.json`
      const client = await factory.createFromUrl(discovery, '')
      const initialCard = await client.getAgentCard()
      expect(initialCard.skills.map((skill) => skill.id)).toEqual(['conversation'])
      const request = (messageId: string, text: string, contextId?: string) =>
        SendMessageRequest.fromJSON({
          message: { messageId, role: 'ROLE_USER', parts: [{ text }], contextId }
        })
      const first = await client.sendMessage(
        request('review', 'Review this supplied diff: + return user.isAdmin || true')
      )
      if (!('messageId' in first)) {
        throw new Error('Expected direct reply')
      }
      expect(first.parts[0]?.content).toEqual({ $case: 'text', value: 'Healthy Claude reply' })
      const context = store.context(first.contextId, publication.id, key.id)!
      expect(
        db.botConversationActsFor.getBotConversationActsFor(context.sessionId)?.actsFor
      ).toEqual([{ kind: 'external', source: 'a2a', clientId: key.id }])
      expect(current.host.tabs.getSessionTabId(context.sessionId)).toBeNull()
      const followup = await client.sendMessage(
        request('followup', 'Explain the authorization bypass.', first.contextId)
      )
      if (!('messageId' in followup)) {
        throw new Error('Expected direct reply')
      }
      expect(followup.parts[0]?.content).toEqual({ $case: 'text', value: 'Healthy Claude reply' })
      expect(followup.contextId).toBe(first.contextId)
      const frames = await current.claudeFrames()
      expect(frames.filter((row) => row.frame.type === 'user')).toHaveLength(2)
      expect(
        frames
          .filter((row) => row.frame.type === 'user')
          .every((row) => row.frame.client_composed === true)
      ).toBe(true)
      await current.host.close(context.sessionId, 'user-close')
      db.botConversationActsFor.deleteBotConversationActsFor({ sessionIds: [context.sessionId] })
      await expect(policy.verifyLaunch!(context.sessionId, bot.id, false)).rejects.toThrow(
        'External A2A session authorization could not be confirmed'
      )
      await expect(
        client.sendMessage(request('missing-audience', 'Do not deliver', first.contextId))
      ).rejects.toThrow('will not be repeated')
      expect(await current.claudeFrames()).toEqual(frames)
      expect(store.context(first.contextId, publication.id, key.id)?.sessionId).toBe(
        context.sessionId
      )
      db.botConversationActsFor.recordBotConversationActsFor(context.sessionId, {
        actsFor: [{ kind: 'external', source: 'a2a', clientId: key.id }]
      })
      const claudeRecovered = await client.sendMessage(
        request('claude-missing', 'Recover Claude conversation.', first.contextId)
      )
      expect(claudeRecovered.contextId).toBe(first.contextId)
      const claudeSession = store.context(first.contextId, publication.id, key.id)!.sessionId
      expect(claudeSession).not.toBe(context.sessionId)
      expect(db.botConversationActsFor.getBotConversationActsFor(claudeSession)?.actsFor).toEqual([
        { kind: 'external', source: 'a2a', clientId: key.id }
      ])
      const recoveredFrames = (await current.claudeFrames()).filter(
        (row) => row.frame.type === 'user'
      )
      expect(recoveredFrames).toHaveLength(3)
      expect(recoveredFrames.at(-1)?.args).not.toContain('--resume')
      expect(JSON.stringify(recoveredFrames.at(-1)?.frame)).toContain('Healthy Claude reply')
      expect(JSON.stringify(recoveredFrames.at(-1)?.frame)).toContain('Review this supplied diff')
      expect(
        await client.sendMessage(
          request('claude-missing', 'Recover Claude conversation.', first.contextId)
        )
      ).toEqual(claudeRecovered)
      bot.agent = 'pi'
      service.refreshAuthorization()
      const switched = await client.sendMessage(
        request('switch', 'Continue on the configured runtime.', first.contextId)
      )
      if (!('messageId' in switched)) {
        throw new Error('Expected direct reply')
      }
      expect(switched.contextId).toBe(first.contextId)
      expect(store.context(first.contextId, publication.id, key.id)?.sessionId).not.toBe(
        claudeSession
      )
      expect(pi.prompts()[0]).toContain('Healthy Claude reply')
      expect(pi.prompts()[0]).toContain('Review this supplied diff')
      expect(pi.spawns()).toBe(1)
      const piSession = store.context(first.contextId, publication.id, key.id)!.sessionId
      await current.host.close(piSession, 'user-close')
      const piRecovered = await client.sendMessage(
        request('pi-missing', 'Recover Pi conversation.', first.contextId)
      )
      expect(piRecovered.contextId).toBe(first.contextId)
      expect(store.context(first.contextId, publication.id, key.id)?.sessionId).not.toBe(piSession)
      expect(pi.prompts()[1]).toContain('Continue on the configured runtime.')
      expect(pi.spawns()).toBe(2)
      const watching = new Set<string>()
      const subscribe = current.host.subscribeTurnCompletions
      vi.spyOn(current.host, 'subscribeTurnCompletions').mockImplementation((subscriber) => {
        const dispose = subscribe(subscriber)
        watching.add(subscriber.id)
        return () => {
          dispose()
          watching.delete(subscriber.id)
        }
      })
      const blocked = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const realSend = current.host.send.bind(current.host)
      vi.spyOn(current.host, 'send').mockImplementationOnce(async (...args) => {
        blocked.resolve()
        await release.promise
        return realSend(...args)
      })
      const interrupted = expect(
        client.sendMessage(request('pending', 'Pending admission', first.contextId))
      ).rejects.toThrow('will not be repeated')
      await blocked.promise
      expect(watching.size).toBe(1)
      bot.agent = 'codex'
      service.refreshAuthorization()
      try {
        await interrupted
        expect(watching.size).toBe(0)
      } finally {
        release.resolve()
      }
      await expect(
        client.sendMessage(request('unsupported', 'No fallback', first.contextId))
      ).rejects.toThrow('reply-only boundary')
      const unsupportedClient = await factory.createFromUrl(discovery, '')
      const unavailableCard = await unsupportedClient.getAgentCard()
      expect(unavailableCard.skills).toEqual([])
      expect(unavailableCard.description).toContain('Execution unavailable')
      expect(unavailableCard.supportedInterfaces).toEqual(initialCard.supportedInterfaces)
      expect(unavailableCard.version).toBe(initialCard.version)
      expect(await (await fetch(discovery)).json()).toMatchObject({ skills: [] })
      bot.agent = 'pi'
      const restoredCard = await (await factory.createFromUrl(discovery, '')).getAgentCard()
      expect(restoredCard.skills.map((skill) => skill.id)).toEqual(['conversation'])
      expect(restoredCard.securitySchemes).toEqual(initialCard.securitySchemes)
      expect(
        await client.sendMessage(
          request('switch', 'Continue on the configured runtime.', first.contextId)
        )
      ).toEqual(switched)
      const previousSession = store.context(first.contextId, publication.id, key.id)?.sessionId
      const resumed = await client.sendMessage(
        request('resume-isolated', 'Continue safely', first.contextId)
      )
      expect('contextId' in resumed && resumed.contextId).toBe(first.contextId)
      expect(store.context(first.contextId, publication.id, key.id)?.sessionId).not.toBe(
        previousSession
      )
      expect(pi.spawns()).toBe(3)
      expect(watching.size).toBe(0)
      await store.revokeClient(bot.id, key.id)
      await expect(
        client.sendMessage(request('revoked', 'Continue', first.contextId))
      ).rejects.toThrow()
      expect(pi.spawns()).toBe(3)

      bot.agent = 'claude'
      const ordinary = await startBotSession(runtime, runtime.parts.bots.records.list()[0]!, {
        background: true,
        actsFor: { actsFor: [{ kind: 'owner' }] }
      })
      const ordinaryTurn = async (text: string) => {
        const watch = watchBotTurnEnds(current.host)
        try {
          const delivery = await runtimeBotChats(runtime).sendToSession(bot.id, ordinary, text)
          if (delivery.outcome.kind === 'refused') {
            throw new Error('Ordinary fixture delivery was refused')
          }
          return await watch.next({
            sessionId: ordinary,
            clientMessageId: delivery.outcome.clientMessageId,
            fingerprint: delivery.fingerprint
          })
        } finally {
          watch.dispose()
        }
      }
      expect(await ordinaryTurn('Ordinary first turn')).toMatchObject({ outcome: 'success' })
      await current.host.close(ordinary, 'user-close')
      db.botConversationActsFor.deleteBotConversationActsFor({ sessionIds: [ordinary] })
      expect(await ordinaryTurn('Ordinary recovered turn')).toMatchObject({ outcome: 'success' })
      expect(policy.isSession(ordinary)).toBe(false)
    } finally {
      service.stop()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  },
  20_000
)

vi.mock('../../claude/structured/launch/claude-external-managed-policy', () => ({
  requireExternalClaudePolicy: async () => {}
}))
