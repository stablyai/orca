import { defineMethod } from '../../core'
import { DictationServerSet } from '../../../../../shared/speech/dictation-server-params'

// The desktop's OpenAI-compatible dictation provider, for hosts without Settings (`orca serve`).
export const SPEECH_DICTATION_SERVER_METHODS = [
  defineMethod({
    name: 'speech.dictationServer.status',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.getDictationServerStatus()
  }),
  defineMethod({
    name: 'speech.dictationServer.set',
    permission: 'settings-write',
    share: 'not-shared',
    params: DictationServerSet,
    handler: async (params, { runtime }) => runtime.setDictationServer(params)
  }),
  defineMethod({
    name: 'speech.dictationServer.clear',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.clearDictationServer()
  })
] as const
