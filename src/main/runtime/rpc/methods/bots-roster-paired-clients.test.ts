import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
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
  it("gives them to this Orca's own callers and never to a paired caller", async () => {
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime.bots, 'roster').mockResolvedValue([])
    vi.spyOn(runtime, 'listOrchestrationWorkerServers').mockResolvedValue([])
    clientAskPullStarted(
      runtime,
      { deviceId: 'device_a', fingerprint: 'fp_a' },
      {
        session: 's',
        installationId: 'install_a',
        name: "Alice's Mac",
        bots: [{ id: 'docs', name: 'Docs' }]
      }
    )
    const dispatch = (context: Parameters<RpcDispatcher['dispatch']>[1]) =>
      new RpcDispatcher({ runtime, methods: BOT_METHODS })
        .dispatch(
          {
            id: 'roster',
            authToken: 'local',
            method: 'bots.roster',
            params: { allComputers: true }
          },
          context
        )
        .then((response) => (response.ok ? response.result : response.error))

    expect(await dispatch({ caller: { kind: 'desktop' } })).toMatchObject({
      clients: [
        { name: "Alice's Mac", onClient: 'install_a', bots: [{ id: 'docs', name: 'Docs' }] }
      ]
    })
    expect(
      await dispatch({
        authenticatedCallerFingerprint: 'fp_a',
        pairedDeviceId: 'device_a',
        clientKind: 'runtime'
      })
    ).toEqual({ bots: [] })
  })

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
    vi.spyOn(runtime, 'listOrchestrationWorkerServers').mockResolvedValue([])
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
      const run = db.createRun({
        objective: 'Shared work',
        coordinatorHandle: coordinator,
        coordinatorPaneKey: null
      })
      const dispatchFor = (assigneeHandle: string) => {
        const task = db.createTask({ runId: run.id, spec: assigneeHandle })
        db.createDispatchContext({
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
})
