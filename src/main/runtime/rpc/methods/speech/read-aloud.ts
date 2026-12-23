import { defineMethod } from '../../core'
import { InvalidArgumentError } from '../../rpc-argument-errors'
import {
  ReadAloudServerSet,
  ReadAloudSynthesize
} from '../../../../../shared/speech/read-aloud/read-aloud-params'
import {
  clearReadAloudServer,
  getReadAloudServerStatus,
  readReadAloudServer,
  saveVerifiedReadAloudServer
} from '../../../../speech/read-aloud/read-aloud-server-store'
import {
  ReadAloudSynthesisError,
  synthesizeReadAloudClip
} from '../../../../speech/read-aloud/read-aloud-synthesis-client'

/** Text to speech for clients (the phone's read-aloud): the host calls its configured voice server. */
export const SPEECH_READ_ALOUD_METHODS = [
  defineMethod({
    name: 'speech.readAloudServer.status',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => getReadAloudServerStatus()
  }),
  defineMethod({
    name: 'speech.readAloudServer.set',
    permission: 'settings-write',
    share: 'not-shared',
    params: ReadAloudServerSet,
    handler: async (params) => saveVerifiedReadAloudServer(params)
  }),
  defineMethod({
    name: 'speech.readAloudServer.clear',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: async () => clearReadAloudServer()
  }),
  defineMethod({
    name: 'speech.readAloud.synthesize',
    permission: 'workspace',
    share: 'not-shared',
    params: ReadAloudSynthesize,
    handler: async (params, { runtime }) => {
      // A code, not the store's message: the phone sends this reply to its own voice.
      const provider = await readReadAloudServer().catch(() => {
        throw new InvalidArgumentError('read_aloud_unreadable')
      })
      if (!provider) {
        throw new InvalidArgumentError('read_aloud_not_configured')
      }
      try {
        const speed = runtime.requireStore().getSettings().voice?.callReplyRate
        return await synthesizeReadAloudClip(provider, params.text, speed)
      } catch (error) {
        if (error instanceof ReadAloudSynthesisError) {
          // Codes only, here and to the phone: provider prose can echo a key too short to redact.
          const status = error.httpStatus ? `, HTTP ${error.httpStatus}` : ''
          console.warn(`[speech] voice synthesis failed (${error.code}${status})`)
          throw new Error(error.code)
        }
        throw error
      }
    }
  })
] as const
