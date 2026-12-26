import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import { PeerMailPullParams } from '../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { botShareCallerScopeOf } from '../server/pairing/device-principal'
import type { BotShareDevice } from '../server/pairing/bot-share-device-store'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { setPairedServerAccess } from '../../orchestration/db/federation/paired-server-asks-store'
import { pairedServerPullParams } from '../../orchestration/federation/paired-server-asks/paired-server-asks-loop'
import {
  clientAskPullStarted,
  requireListeningClient
} from '../../orchestration/federation/client-asks/client-ask-listeners'
import { clientAskCallerBotId } from '../../orchestration/federation/client-asks/client-ask-root-session'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from './bots'

describe("bots.roster's paired computers", () => {
  it("scopes paired computers to the caller's root agent for chats, minted-handle workers, and terminal agents", async () => {
    const runtime = new OrcaRuntimeService(null)
    const db = new OrchestrationDb(':memory:')
    runtime.setOrchestrationDb(db)
    const sharedAgent = makeTestBot({
      id: 'shared-agent',
      name: 'Shared Agent',
      folderWorkspaceId: 'folder-shared-agent',
      chatSessionId: '11111111-1111-4111-8111-111111111111'
    })
    const otherAgent = makeTestBot({
      id: 'other-agent',
      name: 'Other Agent',
      folderWorkspaceId: 'folder-other-agent',
      chatSessionId: '22222222-2222-4222-8222-222222222222'
    })
    vi.spyOn(runtime.bots, 'list').mockReturnValue([sharedAgent, otherAgent])
    vi.spyOn(runtime.bots, 'roster').mockResolvedValue([])
    vi.spyOn(runtime.parts.orchestration, 'listOrchestrationWorkerServers').mockResolvedValue([])
    const workspaces = new Map([
      [sharedAgent.chatSessionId, folderWorkspaceKey(sharedAgent.folderWorkspaceId)],
      [otherAgent.chatSessionId, folderWorkspaceKey(otherAgent.folderWorkspaceId)]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host carrying only the conversation lookups botOfSession and lineage reads use.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) =>
            workspaces.has(id) ? { location: { workspaceId: workspaces.get(id) } } : null,
          listConversations: () => []
        }
      }
    } as unknown as StructuredAgentSessionHost)

    const mintedHandle = mintStructuredWorkerHandle()
    try {
      const pull = (
        deviceId: string,
        installationId: string,
        name: string,
        bots: { id: string; name: string }[],
        sharedBotId?: string
      ) =>
        clientAskPullStarted(
          runtime,
          { deviceId, fingerprint: `fp_${deviceId}`, ...(sharedBotId ? { sharedBotId } : {}) },
          { session: `s_${deviceId}`, installationId, name, bots }
        )
      pull('dev_pair', 'install_both', 'Cedar', [{ id: 'pair-a', name: 'Pair' }])
      pull('dev_share', 'install_both', 'Cedar', [{ id: 'share-a', name: 'Share' }], 'shared-agent')
      pull('dev_only', 'install_only', 'Maple', [{ id: 'maple-a', name: 'Maple' }], 'shared-agent')

      const coordinator = `orca_session_id:${sharedAgent.chatSessionId}`
      const run = db.runs.createRun({
        objective: 'Shared work',
        coordinatorHandle: coordinator,
        coordinatorPaneKey: null
      })
      const dispatchFor = (assigneeHandle: string) => {
        const task = db.tasks.createTask({ runId: run.id, spec: assigneeHandle })
        db.dispatches.createDispatchContext({
          taskId: task.id,
          assigneeHandle,
          creator: { kind: 'terminal', handle: coordinator },
          maxDepth: 3
        })
      }
      // 1. Structured worker with a minted handle (session id resolves to mintedHandle via host party).
      const workerSession = parseOrcaSessionAddress(
        'orca_session_id:33333333-3333-4333-8333-333333333333'
      )!
      structuredWorkerIdentities.register({
        handle: mintedHandle,
        sessionId: workerSession,
        agent: 'claude',
        paneKey: mintStructuredWorkerPaneKey(workerSession),
        processIncarnation: structuredWorkerProcessIncarnation(workerSession),
        worktreeId: 'wt-worker-1',
        hostScope: { kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID }
      })
      dispatchFor(mintedHandle)
      // 2. Terminal agent with no injected session id (identified only by its terminal handle).
      const terminalWorker = 'term_worker_1'
      dispatchFor(terminalWorker)

      const roster = (extra: Record<string, unknown>) =>
        new RpcDispatcher({ runtime, methods: BOT_METHODS })
          .dispatch(
            {
              id: 'roster',
              authToken: 'local',
              method: 'bots.roster',
              params: { allComputers: true, ...extra }
            },
            { caller: { kind: 'desktop' } }
          )
          .then((response) => (response.ok ? response.result : response.error))

      const sharedView = {
        clients: [
          { name: 'Cedar', onClient: 'install_both', bots: [{ id: 'share-a', name: 'Share' }] },
          { name: 'Maple', onClient: 'install_only', bots: [{ id: 'maple-a', name: 'Maple' }] }
        ]
      }
      expect(await roster({ callerSessionId: otherAgent.chatSessionId })).toMatchObject({
        clients: [
          { name: 'Cedar', onClient: 'install_both', bots: [{ id: 'pair-a', name: 'Pair' }] }
        ]
      })
      for (const [params, sendCaller] of [
        [{ callerSessionId: sharedAgent.chatSessionId }, coordinator],
        [{ callerSessionId: workerSession }, mintedHandle],
        [{ callerTerminalHandle: terminalWorker }, terminalWorker]
      ] as const) {
        expect(await roster(params)).toMatchObject(sharedView)
        const botId = clientAskCallerBotId(runtime, sendCaller)
        expect(requireListeningClient(runtime, 'install_both', '', botId).deviceId).toBe(
          'dev_share'
        )
        expect(requireListeningClient(runtime, 'install_only', '', botId).deviceId).toBe('dev_only')
      }
    } finally {
      structuredWorkerIdentities.forget(mintedHandle)
      setStructuredAgentSessionHost(null)
      db.close()
    }
  })

  it('shares owner-approved specialty only to allowed servers, refuses CLI and teammates, and omits by default', async () => {
    const runtime = new OrcaRuntimeService(null)
    const db = new OrchestrationDb(':memory:')
    runtime.setOrchestrationDb(db)
    setPairedServerAccess(db, { serverKey: 'fp_a', environmentId: 'A', state: 'allowed' })
    setPairedServerAccess(db, { serverKey: 'fp_b', environmentId: 'B', state: 'dismissed' })
    let bots: Bot[] = [
      makeTestBot({ id: 'bot-a', name: 'Alpha' }),
      makeTestBot({ id: 'bot-paused', name: 'Paused', paused: true, sharedSpecialty: 'Hidden' })
    ]
    vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.bots, 'list').mockImplementation(() => bots)
    vi.spyOn(runtime.bots, 'roster').mockImplementation(async () =>
      bots.map((bot) => ({
        id: bot.id,
        name: bot.name,
        agent: bot.agent,
        paused: bot.paused,
        specialty: 'From local SOUL.md',
        linked: []
      }))
    )
    vi.spyOn(runtime, 'listOrchestrationWorkerServers').mockResolvedValue([])
    vi.spyOn(runtime.bots, 'update').mockImplementation(async (botId, edit) => {
      const current = bots.find((entry) => entry.id === botId)
      if (!current) {
        throw new Error('bot_not_found')
      }
      const patch = typeof edit === 'function' ? edit(current) : edit
      const next = patch
        ? { ...applyBotUpdates(current, patch), updatedAt: current.updatedAt + 1 }
        : current
      bots = bots.map((entry) => (entry.id === botId ? next : entry))
      return next
    })

    const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
    const updateAs = (
      updates: Record<string, unknown>,
      options: Parameters<RpcDispatcher['dispatch']>[1]
    ) =>
      dispatcher.dispatch(
        { id: 'u1', authToken: 't', method: 'bots.update', params: { botId: 'bot-a', updates } },
        options
      )
    const pullAndRead = (env: string) => {
      const wire = pairedServerPullParams(runtime, db, {
        environmentId: env,
        serverName: env,
        serverKey: `fp_${env.toLowerCase()}`,
        pairing: 'pair-1',
        wire: { session: `s_${env}`, installationId: 'client-1', name: 'Owner Mac' }
      })
      const parsed = PeerMailPullParams.parse({ waitMs: 0, ...wire })
      if (parsed.clientAsks) {
        clientAskPullStarted(
          runtime,
          { deviceId: 'dev-client', fingerprint: 'fp-client' },
          parsed.clientAsks
        )
      }
      return dispatcher
        .dispatch(
          { id: 'r1', authToken: 't', method: 'bots.roster', params: { allComputers: true } },
          { caller: { kind: 'desktop' } }
        )
        .then((res) => {
          if (!res.ok || typeof res.result !== 'object' || res.result === null) {
            return []
          }
          return 'clients' in res.result ? res.result.clients : []
        })
    }

    const shareDevice: BotShareDevice = {
      deviceId: 'share-dev',
      scope: 'runtime',
      devicePublicKeyB64: '',
      pairedAt: 1,
      botId: 'bot-a',
      accountId: 'acct-mate'
    }
    const teammate = botShareCallerScopeOf(shareDevice, [BOTS_SHARE_WORKSPACES_CAPABILITY])

    try {
      // Default omits specialty and never falls back to local SOUL.md specialty.
      expect(await pullAndRead('A')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [{ id: 'bot-a', name: 'Alpha' }] }
      ])
      expect(await pullAndRead('B')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [] }
      ])

      // Agent CLI and teammates cannot set sharedSpecialty.
      expect(
        (await updateAs({ sharedSpecialty: 'Blocked' }, { caller: { kind: 'local-cli' } })).ok
      ).toBe(false)
      expect((await updateAs({ sharedSpecialty: 'Blocked' }, { callerScope: teammate })).ok).toBe(
        false
      )

      // Owner sets, reads on allowed server only, then clears.
      expect(
        (
          await updateAs(
            { sharedSpecialty: '  Backend PR reviews  ' },
            { caller: { kind: 'desktop' } }
          )
        ).ok
      ).toBe(true)
      expect(await pullAndRead('A')).toEqual([
        {
          name: 'Owner Mac',
          onClient: 'client-1',
          bots: [{ id: 'bot-a', name: 'Alpha', specialty: 'Backend PR reviews' }]
        }
      ])
      expect(await pullAndRead('B')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [] }
      ])
      expect((await updateAs({ sharedSpecialty: null }, { caller: { kind: 'desktop' } })).ok).toBe(
        true
      )
      expect(await pullAndRead('A')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [{ id: 'bot-a', name: 'Alpha' }] }
      ])
    } finally {
      db.close()
    }
  })
})
