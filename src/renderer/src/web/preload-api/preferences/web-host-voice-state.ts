import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { HOST_VOICE_STORAGE_KEY, readJson, writeJson } from '../web-storage'

type HostVoiceEnabledMap = Record<string, boolean>

export function readHostVoiceEnabled(owner: string | null): boolean | undefined {
  if (!owner) {
    return undefined
  }
  const map = readJson<HostVoiceEnabledMap>(HOST_VOICE_STORAGE_KEY, {})
  return typeof map[owner] === 'boolean' ? map[owner] : undefined
}

export function recordHostVoice(owner: string | null, voice: GlobalSettings['voice']): void {
  if (!owner || !voice) {
    return
  }
  const enabled = voice.enabled === true
  const map = readJson<HostVoiceEnabledMap>(HOST_VOICE_STORAGE_KEY, {})
  if (map[owner] === enabled) {
    return
  }
  try {
    writeJson(HOST_VOICE_STORAGE_KEY, { ...map, [owner]: enabled })
  } catch {
    // Full or denied localStorage must not block settings refresh.
  }
}
