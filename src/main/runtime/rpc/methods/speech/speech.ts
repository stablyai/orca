import { defineMethod } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  DictationChunk,
  DictationHandle,
  DictationSetup,
  DictationStart,
  OpenAiSpeechKeySet,
  SpeechModelAction,
  SpeechModelDelete,
  SpeechSetupRead
} from '#shared/rpc-contract/speech/speech-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const loadSpeech = (runtime: OrcaRuntimeService) =>
  runtime.parts.commands.mobileSpeechOwners.loadMobileSpeech()

export const SPEECH_METHODS = [
  defineMethod({
    name: 'speech.models.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SpeechSetupRead,
    handler: async (params, { runtime }) => runtime.listMobileSpeechModels(params ?? {})
  }),
  defineMethod({
    name: 'speech.models.download',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SpeechModelAction,
    handler: async (params, { runtime }) => runtime.downloadMobileSpeechModel(params.modelId)
  }),
  defineMethod({
    name: 'speech.models.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SpeechModelDelete,
    handler: async (params, { runtime }) =>
      runtime.deleteMobileSpeechModel(params.modelId, params.locale, params.namesDeepgramKey)
  }),
  defineMethod({
    name: 'speech.dictation.setup',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationSetup,
    // Zod leaves absent fields out, so only what the phone sent is written.
    handler: async (params, { runtime }) => runtime.configureMobileDictation(params)
  }),
  defineMethod({
    name: 'speech.dictation.start',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationStart,
    handler: async (params, { runtime, clientId }) =>
      runtime.startMobileDictation({ ...params, clientId })
  }),
  defineMethod({
    name: 'speech.dictation.chunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationChunk,
    handler: (params, { runtime, clientId }): RpcResultByMethod['speech.dictation.chunk'] =>
      runtime.feedMobileDictation({ ...params, clientId })
  }),
  defineMethod({
    name: 'speech.dictation.finish',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationHandle,
    handler: async (
      params,
      { runtime, clientId }
    ): Promise<RpcResultByMethod['speech.dictation.finish']> =>
      runtime.finishMobileDictation({ ...params, clientId })
  }),
  defineMethod({
    name: 'speech.dictation.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationHandle,
    handler: async (params, { runtime, clientId }) =>
      runtime.cancelMobileDictation({ ...params, clientId })
  }),
  defineMethod({
    name: 'speech.openAiKey.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.getOpenAiSpeechKeyStatus()
  }),
  defineMethod({
    name: 'speech.openAiKey.set',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OpenAiSpeechKeySet,
    handler: async (params, { runtime }) => runtime.setOpenAiSpeechKey(params.apiKey)
  }),
  defineMethod({
    name: 'speech.openAiKey.clear',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.clearOpenAiSpeechKey()
  }),
  defineMethod({
    name: 'speech.deepgramKey.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => (await loadSpeech(runtime)).deepgramKeyStatus()
  }),
  defineMethod({
    name: 'speech.deepgramKey.set',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    // Same shape and paste-mistake cap as the OpenAI key.
    params: OpenAiSpeechKeySet,
    handler: async (params, { runtime }) =>
      (await loadSpeech(runtime)).setDeepgramKey(params.apiKey)
  }),
  defineMethod({
    name: 'speech.deepgramKey.clear',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => (await loadSpeech(runtime)).clearDeepgramKey()
  })
]
