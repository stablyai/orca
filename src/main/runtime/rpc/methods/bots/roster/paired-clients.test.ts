import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { PeerMailPullParams } from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../../../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../../../../persistence/profile-state/profile-state-sqlite-authority'
import { setPairedServerAccess } from '../../../../orchestration/db/federation/paired-server-asks-store'
import { pairedServerPullParams } from '../../../../orchestration/federation/paired-server-asks/paired-server-asks-loop'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  clientAskPullStarted,
  requireListeningClient
} from '../../../../orchestration/federation/client-asks/client-ask-listeners'
import { clientAskCallerBotId } from '../../../../orchestration/federation/client-asks/client-ask-root-session'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { RpcDispatcher } from '../../../dispatcher'
import { BOT_METHODS } from '../../bots'

describe("bots.roster's paired computers", () => {
  it("scopes paired computers to the caller's root agent for chats, minted-handle workers, and terminal agents", async () => {
    const runtime = new OrcaRuntimeService(null)
    const db = new OrchestrationDb(':memory:')
    runtime.parts.crew.setOrchestrationDb(db)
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
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([sharedAgent, otherAgent])
    vi.spyOn(runtime.parts.bots.records, 'roster').mockResolvedValue([])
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
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-specialty-'))
    const store = createStore()
    const runtime = new OrcaRuntimeService(store)
    const db = new OrchestrationDb(':memory:')
    runtime.parts.crew.setOrchestrationDb(db)
    setPairedServerAccess(db, { serverKey: 'fp_a', environmentId: 'A', state: 'allowed' })
    setPairedServerAccess(db, { serverKey: 'fp_b', environmentId: 'B', state: 'dismissed' })
    store.saveBot(
      makeTestBot({ id: 'bot-a', name: 'Alpha' }),
      makeTestBot({
        id: 'bot-paused',
        name: 'Paused',
        folder: 'paused',
        paused: true,
        sharedSpecialty: 'Hidden'
      })
    )
    vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.parts.bots.records, 'roster').mockResolvedValue([
      {
        id: 'bot-a',
        name: 'Alpha',
        agent: 'codex',
        paused: false,
        specialty: 'From local SOUL.md',
        linked: []
      }
    ])
    vi.spyOn(runtime.parts.orchestration, 'listOrchestrationWorkerServers').mockResolvedValue([])

    const dispatcher = new RpcDispatcher({ runtime, methods: BOT_METHODS })
    const updateAs = (
      updates: Record<string, unknown>,
      options: Parameters<RpcDispatcher['dispatch']>[1]
    ) =>
      dispatcher.dispatch(
        { id: 'u1', authToken: 't', method: 'bots.update', params: { botId: 'bot-a', updates } },
        options
      )
    const pull = (env: string) =>
      pairedServerPullParams(runtime, db, {
        environmentId: env,
        serverName: env,
        serverKey: `fp_${env.toLowerCase()}`,
        pairing: 'pair-1',
        wire: { session: `s_${env}`, installationId: 'client-1', name: 'Owner Mac' }
      })
    const pullAndRead = (env: string) => {
      const parsed = PeerMailPullParams.parse({ waitMs: 0, ...pull(env) })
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

    const teammate = {
      kind: 'bot-share',
      botId: 'bot-a',
      accountId: 'acct-mate',
      workspaceTier: true
    } as const
    const owner = { caller: { kind: 'desktop' } } as const
    const cli = { caller: { kind: 'local-cli' } } as const
    try {
      // Default omits specialty and never falls back to local SOUL.md specialty.
      expect(await pullAndRead('A')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [{ id: 'bot-a', name: 'Alpha' }] }
      ])
      expect(await pullAndRead('B')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [] }
      ])

      expect((await updateAs({ sharedSpecialty: 'Blocked' }, cli)).ok).toBe(false)
      expect(
        (
          await updateAs(
            { sharedSpecialty: 'Blocked' },
            { pairedDeviceId: 'mate', callerScope: teammate }
          )
        ).ok
      ).toBe(false)
      expect(
        (
          await updateAs(
            {
              sharedSpecialty: '  Backend PR \u200b reviews  ',
              expectedSharedSpecialtyRevision: 0
            },
            owner
          )
        ).ok
      ).toBe(true)
      expect(readPersistedState().bots?.[0]?.sharedSpecialty).toBe('Backend PR reviews')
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
      const listed = await dispatcher.dispatch(
        { id: 'l', authToken: 't', method: 'bots.list' },
        cli
      )
      expect(listed).toMatchObject({
        ok: true,
        result: { bots: [{ id: 'bot-a' }, { id: 'bot-paused' }] }
      })
      expect(listed).not.toHaveProperty('result.bots.0.sharedSpecialty')
      expect(listed).not.toHaveProperty('result.bots.0.sharedSpecialtyRevision')
      expect(listed).not.toHaveProperty('result.bots.1.sharedSpecialty')
      const renamed = await updateAs({ name: 'Alpha' }, cli)
      expect(renamed).toMatchObject({ ok: true, result: { bot: { id: 'bot-a' } } })
      expect(renamed).not.toHaveProperty('result.bot.sharedSpecialty')
      expect((await updateAs({ sharedSpecialty: null }, owner)).ok).toBe(true)
      expect(readPersistedState().bots?.[0]).not.toHaveProperty('sharedSpecialty')
      // A draft started while off; both the opt-in and withdrawal happened before it refreshed.
      const stale = {
        sharedSpecialty: 'Edited draft',
        expectedSharedSpecialtyRevision: 0
      }
      expect((await updateAs(stale, owner)).ok).toBe(false)
      expect(await pullAndRead('A')).toEqual([
        { name: 'Owner Mac', onClient: 'client-1', bots: [{ id: 'bot-a', name: 'Alpha' }] }
      ])

      let duringWrite: unknown
      const write = vi
        .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
        .mockImplementationOnce(() => {
          duringWrite = pull('A').clientAsks?.bots
          store.saveBot({ ...store.getBots()[0]!, sidebarOrder: 7 })
          throw new Error('specialty write failed')
        })
      try {
        expect((await updateAs({ sharedSpecialty: 'Unconfirmed' }, owner)).ok).toBe(false)
      } finally {
        write.mockRestore()
      }
      expect(duringWrite).toEqual([{ id: 'bot-a', name: 'Alpha' }])
      expect(pull('A').clientAsks?.bots).toEqual([{ id: 'bot-a', name: 'Alpha' }])
      await store.flushPendingOrThrowAsync()
      expect(readPersistedState().bots?.[0]).toMatchObject({ id: 'bot-a', sidebarOrder: 7 })
      expect(readPersistedState().bots?.[0]?.sharedSpecialtyRevision).toBe(2)
      expect(readPersistedState().bots?.[0]).not.toHaveProperty('sharedSpecialty')
    } finally {
      db.close()
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
    }
  })
})
