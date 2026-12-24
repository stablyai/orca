import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { FederationAttachStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import { startFederatedWorker } from '../../../../../orchestration/legacy-remote-home/federated-worker-start'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { prepareFederationAttachmentWorkerStart } from './launch/worker-start-validation'

describe('federation launch preference forwarding', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('forwards an inherited Cline model to the receiver that settles terminal mode', async () => {
    const { db, runtime, activeRunId } = createWorkerReleaseFixture()
    try {
      vi.spyOn(runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue({
        environmentId: 'env_cline_peer',
        name: 'cline-peer',
        peerFingerprint: 'peer_fp_cline',
        pairingRevision: 1
      })
      vi.spyOn(runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
      const callPeer = vi
        .spyOn(runtime, 'callOrchestrationWorkerServer')
        .mockImplementation(async (_envId, method, payload) => {
          if (method === 'status.get') {
            return {
              runtimeId: 'rt_cline_peer',
              capabilities: [
                ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
                ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY,
                ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
              ]
            }
          }
          const dispatchId =
            typeof payload === 'object' && payload !== null && 'dispatchId' in payload
              ? String(payload.dispatchId)
              : 'ctx_unknown'
          return {
            dispatchId,
            state: 'ready',
            runtimeEpoch: 'rt_cline_peer',
            worktreeId: 'remote-worktree',
            terminalHandle: 'term_remote_worker'
          }
        })

      const receipt = await startFederatedWorker({
        params: {
          spec: 'remote cline bot task',
          from: 'term_coord',
          on: 'cline-peer',
          worktree: 'id:remote-worktree',
          agent: 'cline',
          model: 'cline-pass/deepseek-v4-pro',
          effort: 'high',
          inheritedLaunchPreferences: true
        },
        runtime,
        db,
        bindRunId: () => activeRunId,
        taskDeps: undefined,
        orchestrationMutation: {
          callerFingerprint: 'caller_coord',
          requestId: 'req_inherited_cline_federated',
          method: 'orchestration.workerStart',
          payloadHash: 'hash_inherited_cline_federated'
        }
      })
      expect(receipt).toMatchObject({ state: 'ready' })
      const attachCall = callPeer.mock.calls.find(
        ([, method]) => method === 'orchestration.federationAttachStart'
      )
      const payload = attachCall?.[2]
      expect(payload).toMatchObject({
        agent: 'cline',
        model: 'cline-pass/deepseek-v4-pro',
        effort: 'high',
        inheritedLaunchPreferences: true
      })

      // The receiving host settles the inherited model by its own launch mode.
      const parsed = FederationAttachStartParams.parse(payload)
      expect(parsed.inheritedLaunchPreferences).toBe(true)
      const prepared = await prepareFederationAttachmentWorkerStart({
        params: parsed,
        createsWorktree: false,
        runtime
      })
      expect(prepared.agent).toBe('cline')
      expect(prepared.launch.preferences).toBeUndefined()
      expect(prepared.launch.warning).toContain('does not support launch-time model selection')
    } finally {
      db.close()
    }
  })
})
