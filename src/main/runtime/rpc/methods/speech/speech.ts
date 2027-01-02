import { defineMethod } from '../../core'
import {
  DictationChunk,
  DictationHandle,
  DictationSetup,
  DictationStart,
  DictationVocabularyRead,
  DictationWorkspaceSymbolsScan,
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
      { runtime, callerScope }
    ): Promise<RpcResultByMethod['speech.dictation.vocabulary']> =>
      runtime.getDictationVocabulary(params ?? {}, {
        allowRemoteForward: callerScope?.kind !== 'runtime-paired'
      })
  }),
  defineMethod({
    name: 'speech.dictation.workspaceSymbols',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DictationWorkspaceSymbolsScan,
    handler: async (
      params,
      context
    ): Promise<RpcResultByMethod['speech.dictation.workspaceSymbols']> => {
      // Only paired Orca desktop runtimes (never local CLI, plugins, phones, or bot-share)
      // may request owner-side built-in dictation symbols; external tools must use
      // speech.dictation.vocabulary (opt-in gated).
      if (
        context.callerScope?.kind !== 'runtime-paired' ||
        context.clientKind !== 'runtime' ||
        !context.pairedDeviceId ||
        Boolean(context.plugin)
      ) {
        throw Object.assign(new Error('forbidden'), { code: 'forbidden' })
      }
      return context.runtime.scanDictationWorkspaceSymbols(params, context.signal)
    }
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
