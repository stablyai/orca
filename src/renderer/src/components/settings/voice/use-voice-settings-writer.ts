import { useCallback, useEffect, useRef } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { VoiceSettings } from '#shared/speech/speech-types'

/**
 * Writes part of the voice settings, which persist as one object: each write carries the committed
 * settings plus every edit still being saved, so quick edits never undo each other.
 */
export function useVoiceSettingsWriter(
  voiceSettings: VoiceSettings,
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
): (updates: Partial<VoiceSettings>) => Promise<void> {
  // Render snapshots could undo toggles changed during IPC and disable the microphone picker.
  const committed = useRef(voiceSettings)
  useEffect(() => {
    committed.current = voiceSettings
  }, [voiceSettings])
  const unsaved = useRef<Partial<VoiceSettings>>({})
  const writes = useRef(0)

  return useCallback(
    (updates) => {
      unsaved.current = { ...unsaved.current, ...updates }
      writes.current += 1
      const settle = (): void => {
        writes.current -= 1
        if (writes.current === 0) {
          unsaved.current = {}
        }
      }
      const write = Promise.resolve(
        updateSettings({ voice: { ...committed.current, ...unsaved.current } })
      )
      void write.then(settle, settle)
      // Fields flushed at quit wait for their save.
      return write
    },
    [updateSettings]
  )
}
