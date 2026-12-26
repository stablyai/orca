import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../../../../../orca-profiles/cloud-auth/active-team-capabilities'
import { CodexVoiceParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { structuredAgentSessionImmediatePermission } from '../../../../../native-chat/agent-session-wire/options/structured-agent-session-launch-permission'
import { assertTeamAllowsCloudVoice } from '../../../../../speech/voice-team-policy'
import { defineStreamingMethod } from '../../../core'
import { requireStructuredSessionHost } from '../creation/structured-agent-session-gate'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'
import { structuredAgentSessionSubscriptionId } from './structured-agent-session-subscription-id'

export const CODEX_VOICE_METHOD = defineStreamingMethod({
  name: 'agentSession.codexVoice',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: CodexVoiceParams,
  handler: async ({ sessionId, fence, sdp }, ctx, emit) => {
    const host = requireStructuredSessionHost(ctx, sessionId)
    const id = `voice:${structuredAgentSessionSubscriptionId(ctx, sessionId)}`
    let stop: (() => void) | undefined
    const unwatch = onTeamFeatureBlockChanged(
      ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice,
      (blocked) => {
        if (blocked) {
          stop?.()
        }
      }
    )
    const stream = bindStructuredAgentSessionStream(ctx, id, () => {
      unwatch()
      stop?.()
    })
    try {
      await host.serialize(sessionId, async () => {
        if (stream.isClosed()) {
          return
        }
        assertTeamAllowsCloudVoice()
        const saved = host.deps.store.getRecord(sessionId)
        const adapter = saved && host.deps.agents.registration(saved.provider)?.adapter
        if (
          !saved ||
          !adapter?.openVoice ||
          host.deps.isReadOnlySession?.(sessionId) ||
          adapter.runningPermissionMode?.(sessionId) !==
            (structuredAgentSessionImmediatePermission(host.deps, saved) ?? 'own') ||
          saved.lease.claimStatus !== 'live' ||
          saved.lease.runtimeFence !== fence ||
          saved.lease.handoffStage ||
          saved.lease.unreconciled ||
          host.reads.agentStarting(sessionId) ||
          !host.reads.agentRunning(sessionId)
        ) {
          throw new Error('Voice requires a running chat.')
        }

        stop = adapter.openVoice(sessionId, fence, sdp, (answer) => {
          if (!stream.isClosed()) {
            emit(answer)
            if (answer === null) {
              stream.close()
            }
          }
        })
      })
    } catch (error) {
      stream.close()
      throw error
    }
  }
})
