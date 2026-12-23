import { LiveVoiceParams } from '../../../../../shared/rpc-contract/structured-agent-session/live-voice-params'
import { logVoiceCallEnd } from '../../../../codex/app-server/voice-call-log'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { defineMethod } from '../../core'
import { VoiceCall } from './voice-call'

const calls = new Map<string, VoiceCall>()

export const liveVoiceMethod = defineMethod({
  name: 'agentSession.voiceConversation',
  permission: 'workspace',
  share: 'not-shared',
  params: LiveVoiceParams,
  handler: async (params, ctx) => {
    if (!ctx.caller || !isPersonRpcCaller(ctx) || ctx.callerScope?.kind === 'bot-share') {
      throw new Error('Voice requires a trusted desktop or paired device.')
    }
    const owner = ctx.caller.kind === 'paired-device' ? `device:${ctx.caller.deviceId}` : 'desktop'
    const { sessionId, callId } = params
    const held = calls.get(owner)
    const call = held?.sessionId === sessionId && held.callId === callId ? held : undefined
    if (params.action === 'stop') {
      const reason = `${owner === 'desktop' ? 'mac' : 'phone'}: ${params.reason ?? 'ended'}`
      if (call) {
        call.stop(reason)
      } else if (params.reason) {
        // The host gave up first; the caller's own reason is still the useful one.
        logVoiceCallEnd(reason, callId)
      }
      return {}
    }
    if (params.action !== 'start') {
      if (!call) {
        throw new Error('Voice call ended. Reconnect to continue.')
      }
      if (params.action === 'shareFrame') {
        call.photo.share(params.token, params.image)
      } else if (params.action === 'cancelFrame') {
        call.photo.cancel(params.token)
      } else if (params.action === 'cancelTask') {
        await call.cancel(params.id)
      }
      return call.poll()
    }
    if (held) {
      throw new Error('End the existing voice call before starting another.')
    }
    const next = new VoiceCall(sessionId, callId, () => {
      if (calls.get(owner) === next) {
        calls.delete(owner)
      }
    })
    calls.set(owner, next)
    const sdp = await next.start(ctx, params.sdp)
    return { sdp, chatSessionId: next.chat?.sessionId }
  }
})
