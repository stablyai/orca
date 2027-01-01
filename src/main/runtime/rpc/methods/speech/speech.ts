import { defineMethod } from '../../core'
import {
  DictationChunk,
  DictationHandle,
  DictationSetup,
  DictationStart,
  DictationVocabularyRead,
  OpenAiSpeechKeySet,
  SpeechModelAction,
  SpeechModelDelete,
  SpeechSetupRead
} from '#shared/rpc-contract/speech/speech-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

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
      runtime.deleteMobileSpeechModel(params.modelId, params.locale)
  }),
  defineMethod({
    name: 'speech.dictation.setup',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationSetup,
    handler: async (params, { runtime }) =>
      runtime.configureMobileDictation({
        ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
        ...(params.modelId !== undefined ? { modelId: params.modelId } : {}),
        ...(params.dictationMode !== undefined ? { dictationMode: params.dictationMode } : {}),
        ...(params.dictationHoldToRecord !== undefined
          ? { dictationHoldToRecord: params.dictationHoldToRecord }
          : {}),
        locale: params.locale
      })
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
    name: 'speech.dictation.vocabulary',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DictationVocabularyRead,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['speech.dictation.vocabulary']> =>
      runtime.getDictationVocabulary(params ?? {})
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
  })
]
