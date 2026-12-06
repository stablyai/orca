import { ipcMain, systemPreferences, type IpcMainEvent } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import { ensureSpeechServiceFactories } from '../speech/speech-runtime-service'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

import { SPEECH_IPC_CHANNELS } from '#shared/backend/backend-document-ipc'

export async function requestSpeechMicrophone(): Promise<void> {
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

export function registerLazySpeechHandlers(
  store: Store,
  agentEnvResolvers?: CommitMessageAgentEnvironmentResolvers
): void {
  let audioPortHandler: ((event: IpcMainEvent, sessionId: string) => void) | null = null
  const pendingAudioPortEvents: { event: IpcMainEvent; sessionId: string }[] = []

  ipcMain.on('speech:audioPort', (event, sessionId: string) => {
    if (audioPortHandler) {
      audioPortHandler(event, sessionId)
      return
    }
    pendingAudioPortEvents.push({ event, sessionId })
  })

  registerLazyIpcHandleGroup(SPEECH_IPC_CHANNELS, async (ipc) => {
    const [, { registerSpeechHandlers }] = await Promise.all([
      ensureSpeechServiceFactories(),
      import('./speech')
    ])
    audioPortHandler = registerSpeechHandlers(
      store,
      agentEnvResolvers,
      ipc,
      requestSpeechMicrophone
    )
    for (const queued of pendingAudioPortEvents.splice(0)) {
      audioPortHandler(queued.event, queued.sessionId)
    }
  })

  // Apart from the group above so a pause never waits on the speech services loading.
  registerLazyIpcHandleGroup(['speech:pauseMedia', 'speech:resumeMedia'], async (ipc) => {
    const [{ pauseSystemMedia, resumeSystemMedia }, { abortWhenRendererGone }] = await Promise.all([
      import('../speech/system-media-pause'),
      import('./renderer-requests/renderer-lifetime-abort')
    ])
    let activeHoldCleanup: (() => void) | null = null
    const clearActiveHoldCleanup = (): void => {
      activeHoldCleanup?.()
      activeHoldCleanup = null
    }
    const releaseHold = async (): Promise<void> => {
      clearActiveHoldCleanup()
      await resumeSystemMedia()
    }
    ipc.handle('speech:pauseMedia', (event) => {
      if (event.sender.isDestroyed()) {
        return false
      }
      clearActiveHoldCleanup()
      const lifetime = abortWhenRendererGone(event.sender)
      const onRendererGone = (): void => {
        void releaseHold()
      }
      lifetime.signal.addEventListener('abort', onRendererGone, { once: true })
      activeHoldCleanup = () => {
        lifetime.signal.removeEventListener('abort', onRendererGone)
        lifetime.dispose()
      }
      return pauseSystemMedia()
    })
    ipc.handle('speech:resumeMedia', () => releaseHold())
  })
}
