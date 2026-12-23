import { defineMethod } from '../../core'
import { voiceCallService } from '../../../../voice-call/voice-call-service'
import {
  VoiceCallAnswerParams,
  VoiceCallEndParams,
  VoiceCallListParams,
  VoiceCallStartParams
} from '../../../../../shared/rpc-contract/voice-call/voice-call-params'

/**
 * `voiceCall.*`: native in-app voice call lifecycle. Outbound calls start from a chat surface;
 * inbound calls are rung by a bot or agent through `voiceCall.start` (see `orca voice-call ring`).
 */
export const VOICE_CALL_METHODS = [
  defineMethod({
    name: 'voiceCall.start',
    permission: 'workspace',
    share: 'not-shared',
    params: VoiceCallStartParams,
    handler: async (params) => voiceCallService.start(params)
  }),
  defineMethod({
    name: 'voiceCall.answer',
    permission: 'workspace',
    share: 'not-shared',
    params: VoiceCallAnswerParams,
    handler: async (params) => voiceCallService.answer(params.callId, params.action, params.reason)
  }),
  defineMethod({
    name: 'voiceCall.end',
    permission: 'workspace',
    share: 'not-shared',
    params: VoiceCallEndParams,
    handler: async (params) => voiceCallService.end(params.callId, params.reason)
  }),
  defineMethod({
    name: 'voiceCall.list',
    permission: 'workspace',
    share: 'not-shared',
    params: VoiceCallListParams,
    handler: async (params) => voiceCallService.list(params ?? {})
  })
]
