import { useMemo } from 'react'
import { usePageBridgeClientIfPresent } from '../../../transport/connection/client-context.web'
import {
  BRIDGE_LIVE_VOICE_VERB,
  liveVoiceResultSchema,
  type LiveVoiceBridgeParams,
  type LiveVoiceBridgeResult
} from '../../../mobile-web-shell/bridge/native-capabilities/bridge-live-voice-verb'

export function useMobileLiveVoiceBridge() {
  const client = usePageBridgeClientIfPresent()
  const granted = client?.getShellSession()?.grants.native.includes(BRIDGE_LIVE_VOICE_VERB) === true
  return useMemo(() => {
    if (!client || !granted) {
      return null
    }
    return async (params: LiveVoiceBridgeParams): Promise<LiveVoiceBridgeResult> =>
      liveVoiceResultSchema.parse(
        (await client.callNativeVerb(BRIDGE_LIVE_VOICE_VERB, params)).result
      )
  }, [client, granted])
}
