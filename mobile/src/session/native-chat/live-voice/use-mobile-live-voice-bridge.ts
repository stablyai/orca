import type {
  LiveVoiceBridgeParams,
  LiveVoiceBridgeResult
} from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'

export type MobileLiveVoiceBridge = (
  params: LiveVoiceBridgeParams
) => Promise<LiveVoiceBridgeResult>

export function useMobileLiveVoiceBridge(): MobileLiveVoiceBridge | null {
  return null
}
