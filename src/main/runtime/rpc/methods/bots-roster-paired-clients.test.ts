import { describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  formatOrcaSessionAddress,
  parseOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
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
    const roster = (context: Parameters<RpcDispatcher['dispatch']>[1]) =>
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

    expect(await roster({ caller: { kind: 'desktop' } })).toMatchObject({
      clients: [
        { name: "Alice's Mac", onClient: 'install_a', bots: [{ id: 'docs', name: 'Docs' }] }
      ]
    })
    // A paired computer reading this Orca's roster gets only its bots, never itself back.
    expect(
      await roster({
        authenticatedCallerFingerprint: 'fp_a',
        pairedDeviceId: 'device_a',
        clientKind: 'runtime'
      })
    ).toEqual({ bots: [] })
  })

  it("scopes paired computers to the calling agent's shares and own pairings", async () => {
    const runtime = new OrcaRuntimeService(null)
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
    const workspaceBySession = new Map([
      [sharedAgent.chatSessionId, folderWorkspaceKey(sharedAgent.folderWorkspaceId)],
      [otherAgent.chatSessionId, folderWorkspaceKey(otherAgent.folderWorkspaceId)]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host carrying only the conversation lookup botOfSession reads.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (sessionId: string) => {
            const workspaceId = workspaceBySession.get(sessionId)
            return workspaceId ? { location: { workspaceId } } : null
          },
          listConversations: () => []
        }
      }
    } as unknown as StructuredAgentSessionHost)

    try {
      // One computer has both its own pairing and a share for shared-agent; another only has a share.
      clientAskPullStarted(
        runtime,
        { deviceId: 'device_pair', fingerprint: 'fp_pair' },
        {
          session: 's_pair',
          installationId: 'install_both',
          name: 'Cedar Laptop',
          bots: [{ id: 'pair-bot', name: 'Pair Agent' }]
        }
      )
      clientAskPullStarted(
        runtime,
        { deviceId: 'device_share', fingerprint: 'fp_share', sharedBotId: 'shared-agent' },
        {
          session: 's_share',
          installationId: 'install_both',
          name: 'Cedar Laptop',
          bots: [{ id: 'share-bot', name: 'Share Agent' }]
        }
      )
      clientAskPullStarted(
        runtime,
        {
          deviceId: 'device_share_only',
          fingerprint: 'fp_share_only',
          sharedBotId: 'shared-agent'
        },
        {
          session: 's_share_only',
          installationId: 'install_share_only',
          name: 'Maple Laptop',
          bots: [{ id: 'maple-bot', name: 'Maple Agent' }]
        }
      )

      const rosterFor = (callerSessionId?: string | null) =>
        new RpcDispatcher({ runtime, methods: BOT_METHODS })
          .dispatch(
            {
              id: `roster_${callerSessionId ?? 'none'}`,
              authToken: 'local',
              method: 'bots.roster',
              params: { allComputers: true, ...(callerSessionId ? { callerSessionId } : {}) }
            },
            { caller: { kind: 'desktop' } }
          )
          .then((response) => (response.ok ? response.result : response.error))

      expect(await rosterFor(sharedAgent.chatSessionId)).toMatchObject({
        clients: [
          {
            name: 'Cedar Laptop',
            onClient: 'install_both',
            bots: [{ id: 'share-bot', name: 'Share Agent' }]
          },
          {
            name: 'Maple Laptop',
            onClient: 'install_share_only',
            bots: [{ id: 'maple-bot', name: 'Maple Agent' }]
          }
        ]
      })
      expect(await rosterFor(otherAgent.chatSessionId)).toMatchObject({
        clients: [
          {
            name: 'Cedar Laptop',
            onClient: 'install_both',
            bots: [{ id: 'pair-bot', name: 'Pair Agent' }]
          }
        ]
      })

      // A worker started by shared-agent sees the exact computers and agents its send reaches.
      const db = new OrchestrationDb(':memory:')
      runtime.setOrchestrationDb(db)
      try {
        const workerSessionId = parseOrcaSessionAddress(
          'orca_session_id:33333333-3333-4333-8333-333333333333'
        )!
        const workerAddress = formatOrcaSessionAddress(workerSessionId)
        const coordinatorAddress = `orca_session_id:${sharedAgent.chatSessionId}`
        const run = db.createRun({
          objective: 'Worker run',
          coordinatorHandle: coordinatorAddress,
          coordinatorPaneKey: null
        })
        const task = db.createTask({
          runId: run.id,
          spec: 'Subtask'
        })
        db.createDispatchContext({
          taskId: task.id,
          assigneeHandle: workerAddress,
          creator: { kind: 'terminal', handle: coordinatorAddress },
          maxDepth: 3
        })

        expect(await rosterFor(workerSessionId)).toMatchObject({
          clients: [
            {
              name: 'Cedar Laptop',
              onClient: 'install_both',
              bots: [{ id: 'share-bot', name: 'Share Agent' }]
            },
            {
              name: 'Maple Laptop',
              onClient: 'install_share_only',
              bots: [{ id: 'maple-bot', name: 'Maple Agent' }]
            }
          ]
        })
        const workerBotId = clientAskCallerBotId(runtime, workerAddress)
        expect(
          requireListeningClient(runtime, 'install_both', 'Nothing was sent.', workerBotId).deviceId
        ).toBe('device_share')
        expect(
          requireListeningClient(runtime, 'install_share_only', 'Nothing was sent.', workerBotId)
            .deviceId
        ).toBe('device_share_only')
      } finally {
        db.close()
      }
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })
})
