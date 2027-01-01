import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  BridgeHostFileVerb,
  BridgeNativeVerb
} from '../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import type { BRIDGE_STORE_VERB } from '../mobile-web-shell/bridge/native-capabilities/bridge-store-verb'
import { BRIDGE_SHARED_AGENTS_VERB } from '../mobile-web-shell/bridge/native-capabilities/bridge-shared-agents-verb'
import { serveSharedAgentsVerb } from '../bots/shared-agents/shared-agents-verb-server'
import { phoneSharedAgents } from '../bots/shared-agents/phone-shared-agents'
import { useMediaHandleRegistry } from '../mobile-web-shell/native-capabilities/use-media-handle-registry'
import { createNativeAudioCapture } from './audio-capture/native-audio'
import {
  NATIVE_AUDIO_DEVICE_SAMPLE_RATE,
  nativeAudioDeviceEngine
} from './audio-capture/native-audio-device'
import { createNativeSpeechServer } from './speech/native-speech'
import { nativeSpeechDeviceEngine } from './speech/native-speech-device'
import { serveNativeClipboardVerb } from './clipboard/native-clipboard'
import { serveNativeAnnounceVerb } from './accessibility/native-accessibility-announce'
import { serveNativeAlertVerb } from './alert/native-alert-verb'
import { BRIDGE_ALERT_VERB } from '../mobile-web-shell/bridge/native-capabilities/bridge-alert-verb'
import { BRIDGE_APP_VERB } from '../mobile-web-shell/bridge/app-page/bridge-app-page-names'
import { serveNativeLinkOpenVerb } from './external-links/native-link-open-verb'
import { createNativeMediaVerbServer } from './media-picking/native-media'
import { discardStagedMedia, nativeMediaDeviceDeps } from './media-picking/native-media-device'
import { recomputeOn } from '../hooks/recompute-on'
import { BRIDGE_DIRECT_PAIRINGS_VERB } from '../mobile-web-shell/bridge/native-capabilities/bridge-direct-pairings-verb'
import { directPairingInstallationIds } from '../host-descriptors/direct-pairing-installations'
import {
  BRIDGE_WINDOW_OPEN_VERB,
  windowOpenParamsSchema
} from '../mobile-web-shell/bridge/native-capabilities/bridge-window-verb'
import { canOpenAppWindowSplitScreen, isAllowedAppWindowRoute, openAppWindow } from './multi-window'

export type NativeDeviceVerb = Exclude<
  BridgeNativeVerb,
  'native.storage.read' | BridgeHostFileVerb | 'native.image.act' | typeof BRIDGE_STORE_VERB
>

// Tie stateful audio/media handlers to the page session so replacement documents cannot inherit abandoned microphones or staged handles.
export function useNativeDeviceVerbs(
  sessionId: string | null,
  // The page's own computer: its shared agents and direct pairings are the ones the page reads.
  hostId: string,
  reportsSkippedMedia: boolean
): (verb: NativeDeviceVerb, params: unknown) => Promise<unknown> {
  const reportsSkippedMediaRef = useRef(reportsSkippedMedia)
  useLayoutEffect(() => {
    reportsSkippedMediaRef.current = reportsSkippedMedia
  }, [reportsSkippedMedia])
  const registry = useMediaHandleRegistry({ sessionId, discard: discardStagedMedia })
  const serveMedia = useMemo(
    () =>
      createNativeMediaVerbServer(
        nativeMediaDeviceDeps(registry, () => reportsSkippedMediaRef.current)
      ),
    [registry]
  )
  // A new session is a new document; close any mic its predecessor left open.
  const audio = useMemo(
    () => recomputeOn([sessionId], () => createNativeAudioCapture(nativeAudioDeviceEngine)),
    [sessionId]
  )
  useEffect(() => () => audio.dispose(), [audio])
  const speech = useMemo(
    () => recomputeOn([sessionId], () => createNativeSpeechServer(nativeSpeechDeviceEngine)),
    [sessionId]
  )
  useEffect(() => () => speech.dispose(), [speech])
  return useMemo(
    () => (verb, params) => {
      if (verb === 'native.clipboard.write' || verb === 'native.clipboard.read') {
        return serveNativeClipboardVerb(verb, params)
      }
      if (verb === 'native.speech.act') {
        return speech.serve(params)
      }
      if (verb === 'native.a11y.announce') {
        return Promise.resolve(serveNativeAnnounceVerb(params))
      }
      if (verb === BRIDGE_SHARED_AGENTS_VERB) {
        return serveSharedAgentsVerb(phoneSharedAgents(), hostId, params)
      }
      if (verb === 'native.link.open') {
        return serveNativeLinkOpenVerb(params)
      }
      if (verb === BRIDGE_ALERT_VERB) {
        return serveNativeAlertVerb(params)
      }
      if (verb === BRIDGE_APP_VERB) {
        return Promise.reject(new Error('only an app page may ask the app to act'))
      }
      if (verb === BRIDGE_DIRECT_PAIRINGS_VERB) {
        return Promise.resolve({ installationIds: directPairingInstallationIds(hostId) })
      }
      if (verb === BRIDGE_WINDOW_OPEN_VERB) {
        const { route, sideBySide } = windowOpenParamsSchema.parse(params)
        return Promise.resolve({
          opened:
            isAllowedAppWindowRoute(route) &&
            openAppWindow(route, sideBySide && canOpenAppWindowSplitScreen())
        })
      }
      if (verb === 'native.audio.start') {
        return speech.mayCapture().then((may) =>
          may
            ? audio.serve(verb, params)
            : {
                started: false,
                sampleRate: NATIVE_AUDIO_DEVICE_SAMPLE_RATE,
                permission: 'granted'
              }
        )
      }
      return verb.startsWith('native.audio.') ? audio.serve(verb, params) : serveMedia(verb, params)
    },
    [audio, hostId, serveMedia, speech]
  )
}
