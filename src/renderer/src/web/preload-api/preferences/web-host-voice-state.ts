import { HOST_VOICE_STORAGE_KEY, readJson, writeJson } from '../web-storage'

type HostVoiceEnabledMap = Record<string, boolean>

export function readHostVoiceEnabled(owner: string | null): boolean | undefined {
  if (!owner) {
    return undefined
  }
  const map = readJson<HostVoiceEnabledMap>(HOST_VOICE_STORAGE_KEY, {})
  return typeof map[owner] === 'boolean' ? map[owner] : undefined
}

export function writeHostVoiceEnabled(owner: string | null, enabled: boolean): void {
  if (!owner) {
    return
  }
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
