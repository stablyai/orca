import {
  ipcMain,
  BrowserWindow,
  systemPreferences,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MessagePortMain
} from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { dictationTermsFor } from '#shared/speech/dictation/dictation-dictionary'
import { dictationTextSettingsFor } from '#shared/speech/dictation/dictation-cleanup'
import { findSpeechEngineModulesDir } from '../speech/stt-worker-paths'
import { SPEECH_MODEL_CATALOG, suggestHostSpeechModel } from '../speech/model-catalog'
import { deleteLocalSpeechModel } from '../speech/speech-model-deletion'
import { deleteReadAloudVoice } from '../speech/read-aloud/read-aloud-service'
import { findReadAloudVoice } from '../speech/read-aloud/read-aloud-voices'
import { getSpeechModelManager, getSpeechSttService } from '../speech/speech-runtime-service'
import { getSupportedSpeechModels } from '../speech/speech-platform-support'
import { reconcileUnsupportedSpeechSettings } from '../speech/speech-platform-settings'
import {
  clearOpenAiSpeechApiKey,
  getOpenAiSpeechApiKeyProtection,
  hasOpenAiSpeechApiKey
} from '../speech/openai-api-key-store'
import {
  saveVerifiedOpenAiCompatibleSpeechProvider,
  saveVerifiedOpenAiSpeechApiKey
} from '../speech/openai-api-key-verification'
import {
  clearOpenAiCompatibleSpeechProvider,
  summarizeOpenAiCompatibleSpeechProvider
} from '../speech/openai-compatible-speech-provider-store'
import type { DictationContext, OpenAiCompatibleSpeechProvider } from '#shared/speech/speech-types'
import type { Store } from '../persistence/loading-store/store'
import type { DictationCleanupResult } from '#shared/speech/dictation/dictation-cleanup'
import { cancelDictationCleanup, cleanUpDictatedText } from '../speech/dictation-cleanup-service'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'

// Ten minutes of fast speech is under 20,000 characters; anything far past it isn't dictation.
const MAX_CLEANUP_TEXT_LENGTH = 100_000

export function registerSpeechHandlers(
  store: Store,
  agentEnvResolvers?: CommitMessageAgentEnvironmentResolvers,
  ipc: IpcHandleRegistrar = ipcMain,
  options?: { attachAudioPortListener?: boolean }
): (event: IpcMainEvent, sessionId: string) => void {
  reconcileUnsupportedSpeechSettings(store)

  ipc.handle(
    'speech:cleanUpDictation',
    (
      _event,
      args: { text: string; context?: DictationContext; requestId: string }
    ): Promise<DictationCleanupResult> => {
      if (typeof args?.text !== 'string' || args.text.length > MAX_CLEANUP_TEXT_LENGTH) {
        return Promise.resolve({
          status: 'failed',
          reason: 'Dictated text is too long to clean up.'
        })
      }
      return cleanUpDictatedText(
        {
          text: args.text,
          terms: dictationTermsFor(store.getSettings().voice, {
            dictationTerms: args.context?.repoTerms,
            displayName: args.context?.repoName
          }),
          requestId: typeof args.requestId === 'string' ? args.requestId : undefined
        },
        { getSettings: () => store.getSettings(), getAgentEnvResolvers: () => agentEnvResolvers }
      )
    }
  )

  ipc.handle('speech:cancelDictationCleanup', (_event, requestId: unknown) => {
    if (typeof requestId === 'string') {
      cancelDictationCleanup(requestId)
    }
  })

  ipc.handle('speech:getCatalog', async (_event, options?: { recommend?: boolean }) => {
    const catalog = getSupportedSpeechModels(SPEECH_MODEL_CATALOG)
    if (!options?.recommend) {
      return catalog
    }
    const suggested = await suggestHostSpeechModel(catalog, store.getSettings(), async () =>
      getSpeechSttService(store).hasSpeechGpu(await findSpeechEngineModulesDir())
    )
    return catalog.map((model) => ({ ...model, recommended: model === suggested }))
  })
  ipc.handle('speech:getModelStates', (_event, request?: string | { setup: string }) =>
    getSpeechModelManager(store).getModelStates(
      typeof request === 'string' ? { record: request } : { setup: request?.setup }
    )
  )
  ipc.handle('speech:getOpenAiApiKeyStatus', async () => ({
    configured: await hasOpenAiSpeechApiKey(),
    protection: await getOpenAiSpeechApiKeyProtection()
  }))
  ipc.handle('speech:saveOpenAiApiKey', async (_event, apiKey: string) => {
    await saveVerifiedOpenAiSpeechApiKey(apiKey)
    return { configured: true, protection: await getOpenAiSpeechApiKeyProtection() }
  })
  ipc.handle('speech:clearOpenAiApiKey', async () => {
    await clearOpenAiSpeechApiKey()
    return { configured: false, protection: null }
  })
  ipc.handle('speech:getOpenAiCompatibleProvider', async () => {
    try {
      return await summarizeOpenAiCompatibleSpeechProvider()
    } catch {
      return null
    }
  })
  ipc.handle(
    'speech:saveOpenAiCompatibleProvider',
    (_event, input: OpenAiCompatibleSpeechProvider) =>
      saveVerifiedOpenAiCompatibleSpeechProvider(input)
  )
  ipc.handle('speech:clearOpenAiCompatibleProvider', () => clearOpenAiCompatibleSpeechProvider())

  ipc.handle('speech:downloadModel', async (event, modelId: string) => {
    const manager = getSpeechModelManager(store)
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) {
      return
    }
    const clearProgressCallback = manager.setProgressCallback((id, progress) => {
      if (!window.isDestroyed()) {
        window.webContents.send('speech:downloadProgress', { modelId: id, progress })
      }
    })
    // Scope process-wide model progress callbacks to the download/window lifetime to avoid retaining stale windows.
    let progressCallbackCleared = false
    const cleanupProgressCallback = (): void => {
      if (progressCallbackCleared) {
        return
      }
      progressCallbackCleared = true
      window.off('closed', cleanupProgressCallback)
      clearProgressCallback()
    }
    window.once('closed', cleanupProgressCallback)
    try {
      await manager.downloadModel(modelId)
    } finally {
      cleanupProgressCallback()
    }
  })

  ipc.handle('speech:cancelDownload', async (_event, modelId: string) => {
    await getSpeechModelManager(store).cancelDownload(modelId)
  })

  ipc.handle('speech:deleteModel', async (_event, modelId: string) => {
    if (findReadAloudVoice(modelId)) {
      return deleteReadAloudVoice(getSpeechModelManager(store), modelId)
    }
    await deleteLocalSpeechModel({
      store,
      modelManager: getSpeechModelManager(store),
      sttService: getSpeechSttService(store),
      modelId
    })
  })

  // Renderer run ids restart per document; a retired document's owner must not be reused by its successor.
  const retiredDocumentCounts = new Map<number, number>()
  const getDesktopOwner = (senderId: number, sessionId: string): string =>
    `desktop:${senderId}:${retiredDocumentCounts.get(senderId) ?? 0}:${sessionId}`

  const dictationListeners = new Map<number, { owner: string; cleanup: () => void }>()

  // The preload posts a session's audio port just before its start, on the same ordered pipe.
  const pendingAudioPorts = new Map<string, MessagePortMain>()
  const handleAudioPort = (event: IpcMainEvent, sessionId: string): void => {
    const port = event.ports[0]
    if (port) {
      pendingAudioPorts.set(getDesktopOwner(event.sender.id, sessionId), port)
    }
  }
  if (options?.attachAudioPortListener !== false) {
    ipcMain.on('speech:audioPort', handleAudioPort)
  }

  ipc.handle(
    'speech:startDictation',
    async (event, modelId: string, context?: DictationContext, sessionId = 'desktop') => {
      const senderId = event.sender.id
      const owner = getDesktopOwner(senderId, sessionId)
      const audioPort = pendingAudioPorts.get(owner)
      pendingAudioPorts.delete(owner)
      let directAudio = false
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window) {
        audioPort?.close()
        return { directAudio }
      }
      let rendererRetired = false
      const rendererLifetime = abortWhenRendererGone(event.sender)
      let sessionListenerRemoved = false
      let sessionReady = false
      const cleanupOnRendererGone = (): void => {
        if (!rendererRetired && getDesktopOwner(senderId, sessionId) === owner) {
          retiredDocumentCounts.set(senderId, (retiredDocumentCounts.get(senderId) ?? 0) + 1)
        }
        rendererRetired = true
        cleanupSessionListener()
        void getSpeechSttService(store)
          .stopDictation(owner, { discard: true })
          .catch(() => {})
      }
      const cleanupSessionListener = (): void => {
        sessionListenerRemoved = true
        window.off('closed', cleanupOnRendererGone)
        rendererLifetime.dispose()
        if (dictationListeners.get(senderId)?.cleanup === cleanupSessionListener) {
          dictationListeners.delete(senderId)
        }
      }
      window.once('closed', cleanupOnRendererGone)
      rendererLifetime.signal.addEventListener('abort', cleanupOnRendererGone, { once: true })

      try {
        // macOS can return silent microphone streams without TCC permission; request it before capture.
        if (process.platform === 'darwin') {
          const micStatus = systemPreferences.getMediaAccessStatus('microphone')
          if (micStatus !== 'granted') {
            await systemPreferences.askForMediaAccess('microphone')
            const newStatus = systemPreferences.getMediaAccessStatus('microphone')
            if (newStatus !== 'granted') {
              throw new Error(
                'Microphone access not granted. In System Settings > Privacy & Security > Microphone, ' +
                  'click "+" and add the Electron app, then restart Orca.'
              )
            }
          }
        }

        if (rendererRetired || window.isDestroyed()) {
          cleanupSessionListener()
          return { directAudio }
        }

        await getSpeechSttService(store).startDictation(
          modelId,
          (msg) => {
            if (msg.type === 'ready') {
              sessionReady = true
            }
            if (rendererRetired || window.isDestroyed()) {
              return
            }
            switch (msg.type) {
              case 'ready':
                window.webContents.send('speech:ready', { sessionId })
                break
              case 'partial':
                window.webContents.send('speech:partial', { text: msg.text ?? '', sessionId })
                break
              case 'final':
                window.webContents.send('speech:final', { text: msg.text ?? '', sessionId })
                break
              case 'speech-pending':
                window.webContents.send('speech:pending', { pending: msg.pending, sessionId })
                break
              case 'stopped':
                cleanupSessionListener()
                window.webContents.send('speech:stopped', { sessionId })
                break
              case 'error':
                window.webContents.send('speech:error', { error: msg.error ?? '', sessionId })
                void getSpeechSttService(store)
                  .stopDictation(owner)
                  .catch(() => undefined)
                  .finally(cleanupSessionListener)
                break
            }
          },
          dictationTermsFor(store.getSettings().voice, {
            dictationTerms: context?.repoTerms,
            displayName: context?.repoName
          }),
          owner,
          dictationTextSettingsFor(store.getSettings())
        )
        // Coalesced starts install no sink; only an accepted start supersedes the close hook.
        if (sessionReady) {
          directAudio =
            audioPort !== undefined && getSpeechSttService(store).attachAudioPort(owner, audioPort)
          dictationListeners.get(senderId)?.cleanup()
          if (!sessionListenerRemoved) {
            dictationListeners.set(senderId, { owner, cleanup: cleanupSessionListener })
          }
        } else {
          cleanupSessionListener()
        }
        return { directAudio }
      } catch (err) {
        cleanupSessionListener()
        throw err
      } finally {
        if (!directAudio) {
          audioPort?.close()
        }
      }
    }
  )

  ipc.handle(
    'speech:feedAudio',
    async (_event, buffer: Uint8Array, sampleRate: number, sessionId = 'desktop') => {
      // Preload sends bytes because contextBridge/IPC can zero Float32Array data.
      const samples = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4)
      return getSpeechSttService(store).feedAudio(
        samples,
        sampleRate,
        getDesktopOwner(_event.sender.id, sessionId)
      )
    }
  )

  const handleStop =
    (discard: boolean) =>
    async (event: IpcMainInvokeEvent, sessionId = 'desktop'): Promise<void> => {
      const owner = getDesktopOwner(event.sender.id, sessionId)
      const listener = dictationListeners.get(event.sender.id)
      await getSpeechSttService(store).stopDictation(owner, { discard })
      if (listener?.owner === owner) {
        listener.cleanup()
      }
    }
  ipc.handle('speech:stopDictation', handleStop(false))
  ipc.handle('speech:cancelDictation', handleStop(true))
  return handleAudioPort
}
