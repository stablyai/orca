import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { showRecordingNotSavedToast } from './dictation-toasts'

/** Saves a finished dictation when the user keeps recordings. Call before the session drops it. */
export function keepDictationRecording(recording: DictationKeptRecording | null): void {
  if (
    !recording?.chunks.length ||
    !useAppStore.getState().settings?.voice?.keepRecordings ||
    isWebClientLocation()
  ) {
    return
  }
  // Not awaited, so saving never delays the words.
  void recording.deliver
    .settled()
    .then((allLanded) => {
      const text = recording.deliver.landedText()
      // No recognized words is nothing to keep; words sent to the clipboard still keep their audio.
      if (!text && allLanded) {
        return
      }
      return window.api.speech.saveDictationRecording(recording.chunks, text)
    })
    .catch(showRecordingNotSavedToast)
}
