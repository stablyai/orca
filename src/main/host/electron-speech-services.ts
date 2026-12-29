import { net, session } from 'electron'
import { broadcastToFullWindowsOrFallback } from './full-window-broadcast-port'
import { answerProxyLoginOnce } from '../network/electron-proxy-credentials'
import { DEFAULT_UI_LOCALE } from '#shared/i18n/ui-locale'
import { getSystemLanguageDetection } from '../i18n/system-language'
import { ModelManager } from '../speech/model-manager'
import { SttService } from '../speech/stt-service'
import { createSttGpuPolicy } from '../speech/stt-gpu-failure-marker'
import { spawnSttWorkerWithCpuFallback } from '../speech/stt-worker-cpu-fallback'
import { spawnSttUtilityProcess } from '../speech/stt-worker-utility-process'
import type { SpeechServiceFactories } from '../speech/speech-runtime-service'
import type {
  DownloadIncomingMessage,
  OpenSpeechDownloadRequest
} from '../speech/speech-model-download-response'

/** Chromium honors the app's proxy settings; Node https does not. */
export const openElectronSpeechDownloadRequest: OpenSpeechDownloadRequest = (url) => {
  const request = net.request({ method: 'GET', url })
  answerProxyLoginOnce(request, session.defaultSession)
  return {
    setHeader: (name, value) => {
      request.setHeader(name, value)
    },
    listen: ({ error, response, redirect }) => {
      const onResponse = (incoming: Electron.IncomingMessage): void =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron's IncomingMessage is a Readable stream at runtime; its typings omit the stream half.
        response(incoming as unknown as DownloadIncomingMessage)
      request.on('error', error)
      request.on('response', onResponse)
      request.on('redirect', redirect)
      return () => {
        request.off('error', error)
        request.off('response', onResponse)
        request.off('redirect', redirect)
      }
    },
    abort: () => {
      request.abort()
    },
    end: () => {
      request.end()
    }
  }
}

/** Importing these factories loads Electron net. */
export const electronSpeechServiceFactories: SpeechServiceFactories = {
  createModelManager: (customModelsDir) =>
    new ModelManager(customModelsDir, openElectronSpeechDownloadRequest, undefined, (modelId) => {
      broadcastToFullWindowsOrFallback(null, 'speech:downloadProgress', { modelId, progress: -1 })
    }),
  createSttService: (models, gpuEnabled) => {
    const gpu = createSttGpuPolicy(models.getModelsDir(), gpuEnabled)
    return new SttService(
      models,
      () => spawnSttWorkerWithCpuFallback(spawnSttUtilityProcess, gpu),
      () => spawnSttUtilityProcess({ cpuOnly: false })
    )
  },
  getSystemLocale: () => getSystemLanguageDetection()?.detectedTag ?? DEFAULT_UI_LOCALE
}
