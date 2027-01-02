import { isSecretUnavailableError } from '../credentials/protected-secret-async-cache'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import type { IpcMainEvent, IpcMainInvokeEvent, MessagePortMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { dictationTermsFor } from '#shared/speech/dictation/dictation-dictionary'
import { dictationTextSettingsFor } from '#shared/speech/dictation/dictation-cleanup'
import { findSpeechEngineModulesDir } from '../speech/stt-worker-paths'
import { MAX_CLOUD_AUDIO_SAMPLES } from '../speech/openai-transcription-client'
import {
  getCatalogModel,
  SPEECH_MODEL_CATALOG,
  suggestHostSpeechModel
} from '../speech/model-catalog'
import { deleteLocalSpeechModel } from '../speech/speech-model-deletion'
import type { SttAudioReplay } from '../speech/stt-worker-process'
import { getSpeechModelManager, getSpeechSttService } from '../speech/speech-runtime-service'
import { getSupportedSpeechModels } from '../speech/speech-platform-support'
import { reconcileUnsupportedSpeechSettings } from '../speech/speech-platform-settings'
import {
  clearOpenAiSpeechApiKey,
  getOpenAiSpeechApiKeyProtection,
  hasOpenAiSpeechApiKey
} from '../speech/openai-api-key-store'
import {
  clearDeepgramSpeechApiKey,
  getDeepgramSpeechApiKeyProtection,
  hasDeepgramSpeechApiKey
} from '../speech/deepgram-api-key-store'
import { saveVerifiedDeepgramSpeechApiKey } from '../speech/deepgram-transcription-client'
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
  agentEnvResolvers: CommitMessageAgentEnvironmentResolvers | undefined,
  ipc: IpcHandleRegistrar,
  requestMicrophone: () => Promise<unknown>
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
  ipc.handle('speech:getDeepgramApiKeyStatus', async () => ({
    configured: await hasDeepgramSpeechApiKey(),
    protection: await getDeepgramSpeechApiKeyProtection()
  }))
  ipc.handle('speech:saveDeepgramApiKey', async (_event, apiKey: string) => {
    await saveVerifiedDeepgramSpeechApiKey(apiKey)
    return { configured: true, protection: await getDeepgramSpeechApiKeyProtection() }
  })
  ipc.handle('speech:clearDeepgramApiKey', async () => {
    await clearDeepgramSpeechApiKey()
    return { configured: false, protection: null }
  })
  ipc.handle('speech:getOpenAiCompatibleProvider', async () => {
    try {
      return await summarizeOpenAiCompatibleSpeechProvider()
    } catch (error) {
      if (isDesktopCoreOwnerBackend() && isSecretUnavailableError(error)) {
        throw error
      }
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
    const { sender } = event
    if (sender.isDestroyed()) {
      return
    }
    // A backend sender ends on reload. The desktop routes progress to the current full windows.
    const windowSender = isDesktopCoreOwnerBackend() ? undefined : sender
    const clearProgressCallback = manager.setProgressCallback((id, progress) => {
      if (windowSender) {
        if (!windowSender.isDestroyed()) {
          windowSender.send('speech:downloadProgress', { modelId: id, progress })
        }
      } else if (id === modelId) {
        broadcastToAllWindows('speech:downloadProgress', { modelId, progress })
      }
    })
    windowSender?.once('destroyed', clearProgressCallback)
    try {
      await manager.downloadModel(modelId)
    } finally {
      windowSender?.off('destroyed', clearProgressCallback)
      clearProgressCallback()
    }
  })

  ipc.handle('speech:cancelDownload', async (_event, modelId: string) => {
    await getSpeechModelManager(store).cancelDownload(modelId)
  })

  ipc.handle('speech:deleteModel', async (_event, modelId: string) => {
    await deleteLocalSpeechModel({
      store,
      modelManager: getSpeechModelManager(store),
      sttService: getSpeechSttService(store),
      modelId
    })
  })

  return registerDictationHandlers(store, ipc, requestMicrophone)
}

type DesktopRun = { owner: string; close: () => void; streaming: boolean; replay?: SttAudioReplay }

function registerReplayHandlers(
  ipc: IpcHandleRegistrar,
  find: (senderId: number, sessionId: string) => DesktopRun | undefined
): void {
  ipc.handle(
    'speech:audioBehind',
    (event, sessionId: string, generation: string, decoded: number) => {
      const run = find(event.sender.id, sessionId)
      if (run && run.owner === generation) {
        run.replay?.behind(decoded)
      }
    }
  )
  ipc.handle(
    'speech:replaceAudio',
    (
      event: IpcMainInvokeEvent & { ports?: MessagePortMain[] },
      sessionId: string,
      generation: string
    ) => {
      const run = find(event.sender.id, sessionId)
      const port = event.ports?.[0]
      if (!port || !run || run.owner !== generation || !run.replay?.replace(port)) {
        throw new Error('dictation_canceled')
      }
      event.ports?.pop()
      run.replay = undefined
    }
  )
}

function sendReplayProgress(
  sender: Electron.WebContents,
  sessionId: string,
  generation: string,
  msg: { type: 'coverage' | 'replay' | 'final'; samples?: number; text?: string }
): void {
  const payload = msg.type === 'final' ? { text: msg.text ?? '', sessionId } : { sessionId }
  sender.send(`speech:${msg.type}`, payload, { generation, samples: msg.samples })
}

function registerDictationHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  requestMicrophone: () => Promise<unknown>
): (event: IpcMainEvent, sessionId: string) => void {
  // Renderer run ids restart per document; a retired document's owner must not be reused by its successor.
  const retiredDocumentCounts = new Map<number, number>()
  const getDesktopOwner = (senderId: number, sessionId: string): string =>
    `desktop:${senderId}:${retiredDocumentCounts.get(senderId) ?? 0}:${sessionId}`

  let nextRun = 0
  const runs = new Map<string, DesktopRun>()
  if (isDesktopCoreOwnerBackend()) {
    registerReplayHandlers(ipc, (senderId, sessionId) =>
      runs.get(getDesktopOwner(senderId, sessionId))
    )
  }
  const dictationListeners = new Map<number, { owner: string; cleanup: () => void }>()

  // The preload posts a session's audio port just before its start, on the same ordered pipe.
  const pendingPermissions = new Set<string>()
  const pendingAudioPorts = new Map<string, MessagePortMain>()
  const handleAudioPort = (event: IpcMainEvent, sessionId: string): void => {
    const port = event.ports[0]
    if (port) {
      pendingAudioPorts.set(getDesktopOwner(event.sender.id, sessionId), port)
    }
  }

  ipc.handle(
    'speech:startDictation',
    async (
      event: IpcMainInvokeEvent & { ports?: MessagePortMain[] },
      modelId: string,
      context?: DictationContext,
      sessionId = 'desktop'
    ) => {
      const senderId = event.sender.id
      const key = getDesktopOwner(senderId, sessionId)
      const backend = isDesktopCoreOwnerBackend() && !!event.ports
      if (backend && runs.has(key)) {
        throw new Error('dictation_canceled')
      }
      const owner = backend ? `${key}:${++nextRun}` : key
      const audioPort = backend ? event.ports?.pop() : pendingAudioPorts.get(owner)
      pendingAudioPorts.delete(owner)
      let directAudio = false
      const { sender } = event
      if (sender.isDestroyed()) {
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
        pendingPermissions.delete(owner)
        cleanupSessionListener()
        void getSpeechSttService(store)
          .stopDictation(owner, { discard: true })
          .catch(() => {})
      }
      const cleanupSessionListener = (): void => {
        if (runs.get(key)?.owner === owner) {
          runs.delete(key)
          if (!directAudio) {
            audioPort?.close()
          }
        }
        sessionListenerRemoved = true
        rendererLifetime.dispose()
        if (dictationListeners.get(senderId)?.cleanup === cleanupSessionListener) {
          dictationListeners.delete(senderId)
        }
      }
      rendererLifetime.signal.addEventListener('abort', cleanupOnRendererGone, { once: true })
      const run: DesktopRun = { owner, close: cleanupSessionListener, streaming: false }
      if (backend) {
        runs.set(key, run)
      }

      try {
        // macOS can return silent microphone streams without TCC permission; request it before capture.
        if (process.platform === 'darwin') {
          pendingPermissions.add(owner)
          try {
            await requestMicrophone()
            if (!pendingPermissions.has(owner)) {
              cleanupSessionListener()
              return { directAudio }
            }
          } finally {
            pendingPermissions.delete(owner)
          }
        }

        if (rendererRetired || sender.isDestroyed()) {
          cleanupSessionListener()
          return { directAudio }
        }

        await getSpeechSttService(store).startDictation(
          modelId,
          (msg) => {
            if (msg.type === 'ready') {
              sessionReady = true
            }
            if (rendererRetired || sender.isDestroyed() || (backend && runs.get(key) !== run)) {
              return
            }
            switch (msg.type) {
              case 'ready':
                if (backend && audioPort) {
                  directAudio = getSpeechSttService(store).attachAudioPort(
                    owner,
                    audioPort,
                    (control) => {
                      run.replay = control
                    }
                  )
                  run.streaming = !directAudio
                }
                sender.send('speech:ready', { sessionId })
                break
              case 'partial':
                sender.send('speech:partial', { text: msg.text ?? '', sessionId })
                break
              case 'final':
              case 'coverage':
              case 'replay':
                if (msg.type === 'final' && msg.samples === undefined) {
                  sender.send('speech:final', { text: msg.text ?? '', sessionId })
                } else {
                  sendReplayProgress(sender, sessionId, owner, msg)
                }
                break
              case 'speech-pending':
                sender.send('speech:pending', { pending: msg.pending, sessionId })
                break
              case 'stopped':
                cleanupSessionListener()
                sender.send('speech:stopped', { sessionId })
                break
              case 'error':
                sender.send('speech:error', { error: msg.error ?? '', sessionId })
                void getSpeechSttService(store)
                  .stopDictation(owner, { discard: backend })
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
        if (backend) {
          if (!sessionReady || runs.get(key) !== run) {
            throw new Error('dictation_canceled')
          }
          if (getCatalogModel(modelId)?.provider !== 'local') {
            return { directAudio, cloudSampleLimit: MAX_CLOUD_AUDIO_SAMPLES }
          }
        } else if (sessionReady) {
          directAudio =
            audioPort !== undefined && getSpeechSttService(store).attachAudioPort(owner, audioPort)
          dictationListeners.get(senderId)?.cleanup()
          if (!sessionListenerRemoved) {
            dictationListeners.set(senderId, { owner, cleanup: cleanupSessionListener })
          }
        } else {
          cleanupSessionListener()
        }
        if (run.replay) {
          return { directAudio, generation: owner, stallSeconds: run.replay.stallSeconds }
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
      const key = getDesktopOwner(_event.sender.id, sessionId)
      const run = runs.get(key)
      if (run && !run.streaming) {
        return false
      }
      return getSpeechSttService(store).feedAudio(samples, sampleRate, run?.owner ?? key)
    }
  )

  const handleStop =
    (discard: boolean) =>
    async (event: IpcMainInvokeEvent, sessionId = 'desktop'): Promise<void> => {
      const key = getDesktopOwner(event.sender.id, sessionId)
      const run = runs.get(key)
      const owner = run?.owner ?? key
      if (discard) {
        run?.close()
      }
      pendingPermissions.delete(owner)
      const listener = dictationListeners.get(event.sender.id)
      await getSpeechSttService(store).stopDictation(owner, { discard })
      run?.close()
      if (listener?.owner === owner) {
        listener.cleanup()
      }
    }
  ipc.handle('speech:stopDictation', handleStop(false))
  ipc.handle('speech:cancelDictation', handleStop(true))
  return handleAudioPort
}
