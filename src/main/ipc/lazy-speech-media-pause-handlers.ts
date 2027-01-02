import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export const SPEECH_MEDIA_PAUSE_IPC_CHANNELS = ['speech:pauseMedia', 'speech:resumeMedia'] as const

export function registerLazySpeechMediaPauseHandlers(): void {
  // Apart from the speech group so a pause never waits on the speech services loading.
  registerLazyIpcHandleGroup(SPEECH_MEDIA_PAUSE_IPC_CHANNELS, async (ipc) => {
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
