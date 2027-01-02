import { ipcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultSettings,
  getDefaultVoiceSettings,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { DictationTerm } from '#shared/speech/dictation/dictation-dictionary'
import type * as DictationCleanupService from '../speech/dictation-cleanup-service'

const ipcHandlers = vi.hoisted(
  () => new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
)
const resolveTermsMock = vi.hoisted(() => vi.fn<() => Promise<DictationTerm[]>>())
const startDictationMock = vi.hoisted(() => vi.fn())
const stopDictationMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const cleanUpDictatedTextMock = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, listener)
    }
  }
}))

vi.mock('../speech/workspace-dictation-vocabulary-service', () => ({
  resolveBuiltInDictationTerms: resolveTermsMock,
  warmWorkspaceDictationVocabulary: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../speech/speech-runtime-service', () => ({
  getSpeechSttService: () => ({
    startDictation: startDictationMock,
    stopDictation: stopDictationMock,
    attachAudioPort: vi.fn().mockReturnValue(false),
    feedAudio: vi.fn().mockReturnValue(false)
  }),
  getSpeechModelManager: () => ({
    getModelStates: vi.fn().mockResolvedValue([])
  })
}))

vi.mock('../speech/dictation-cleanup-service', async (importOriginal) => {
  const actual = await importOriginal<typeof DictationCleanupService>()
  return {
    ...actual,
    cleanUpDictatedText: cleanUpDictatedTextMock
  }
})

import { registerSpeechHandlers, type SpeechIpcStore } from './speech'

function setupSpeechIpc() {
  ipcHandlers.clear()
  const store: SpeechIpcStore = {
    getSettings: () => ({
      ...getDefaultSettings('/tmp'),
      voice: { ...getDefaultVoiceSettings(), enabled: true, sttModel: 'openai-gpt-transcribe' }
    }),
    updateSettings: vi.fn(),
    getRepo: () => undefined,
    getFolderWorkspace: () => undefined,
    getWorkspaceSession: () => getDefaultWorkspaceSession()
  }
  registerSpeechHandlers(store, undefined, ipcMain, async () => undefined)
  return ipcHandlers
}

function makeSenderEvent(senderId = 1) {
  return {
    sender: {
      id: senderId,
      isDestroyed: () => false,
      send: vi.fn(),
      once: vi.fn(),
      off: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn()
    }
  }
}

afterEach(() => {
  resolveTermsMock.mockReset()
  startDictationMock.mockReset()
  stopDictationMock.mockReset()
  stopDictationMock.mockResolvedValue(undefined)
  cleanUpDictatedTextMock.mockReset()
})

describe('desktop speech IPC cancellation during vocabulary resolution', () => {
  it('does not call startDictation when speech:cancelDictation arrives while resolving vocabulary', async () => {
    const vocabDeferred = Promise.withResolvers<DictationTerm[]>()
    resolveTermsMock.mockReturnValueOnce(vocabDeferred.promise)
    const handlers = setupSpeechIpc()
    const event = makeSenderEvent(42)

    const startPromise = Promise.resolve(
      handlers.get('speech:startDictation')!(
        event,
        'openai-gpt-transcribe',
        { worktreeId: 'r::/w' },
        'sess-1'
      )
    )
    await vi.waitFor(() => expect(resolveTermsMock).toHaveBeenCalledTimes(1))

    await handlers.get('speech:cancelDictation')!(event, 'sess-1')
    vocabDeferred.resolve([{ term: 'PitchLimit', heardAs: 'pitch limit', hint: true }])
    await startPromise

    expect(startDictationMock).not.toHaveBeenCalled()
  })

  it('aborts cleanup before launching cleanUpDictatedText when canceled during vocabulary resolution', async () => {
    const vocabDeferred = Promise.withResolvers<DictationTerm[]>()
    resolveTermsMock.mockReturnValueOnce(vocabDeferred.promise)
    const handlers = setupSpeechIpc()
    const event = makeSenderEvent(7)

    const cleanupPromise = Promise.resolve(
      handlers.get('speech:cleanUpDictation')!(event, {
        text: 'hello pitch limit',
        context: { worktreeId: 'r::/w' },
        requestId: 'req-cancel-vocab'
      })
    )
    await vi.waitFor(() => expect(resolveTermsMock).toHaveBeenCalledTimes(1))

    await handlers.get('speech:cancelDictationCleanup')!(event, 'req-cancel-vocab')
    vocabDeferred.resolve([{ term: 'PitchLimit', heardAs: 'pitch limit', hint: true }])
    const result = await cleanupPromise

    expect(result).toEqual({ status: 'canceled' })
    expect(cleanUpDictatedTextMock).not.toHaveBeenCalled()
  })
})
